// The document written as a file. A chunk of its own in the data worker,
// loaded with the first export: the first screen writes no files.
//
// The text is made a few rows at a time and handed on in pieces of about a
// megabyte: to the file the File System Access API opened, in a browser
// that has it, and into a Blob in one that doesn't. Either way the page
// never holds the text. Between slices the worker lets its messages in,
// which is how a stop gets through, and says how far it is.
//
// What each format holds:
//
//   geojson  a FeatureCollection, with properties and ids
//   ndjson   the same features, one to a line
//   geotini  the strings, one to a line, under the header of a .geotini file
//   csv      a geotini column, then a column for each property
//   values   the binary values as hex, one to a line
//   wkt      one geometry to a line
//   kml      a Placemark per feature
//   gpx      waypoints and tracks: points and lines only

import { count } from './context.ts';
import type { Host } from './host.ts';
import { featureAt, geometryAt, type Feature, type Model } from './model.ts';
import { pretty } from './pretty.ts';
import { OWN, stringAt, type Writing } from './text.ts';
import type { ExportFormat, ExportJob, Exported, Request } from './types.ts';

// Text is handed on when there is about this much of it.
const PIECE = 1 << 20;
// Work this long, then let the messages in.
const SLICE_MS = 30;

const TYPES: Record<ExportFormat, string> = {
  geojson: 'application/geo+json',
  ndjson: 'application/x-ndjson',
  geotini: 'text/plain',
  csv: 'text/csv',
  values: 'text/plain',
  wkt: 'text/plain',
  kml: 'application/vnd.google-earth.kml+xml',
  gpx: 'application/gpx+xml',
};

class Stopped extends Error {}
class Changed extends Error {}

const now = (): number => performance.now();
const utf8 = new TextEncoder();

/** Where the text goes: a file that is open for writing, or the parts of a Blob. */
class Out {
  bytes = 0;
  private pending: string[] = [];
  private waiting = 0;
  private parts: Blob[] = [];
  private stream: FileSystemWritableFileStream | null;

  constructor(stream: FileSystemWritableFileStream | null) {
    this.stream = stream;
  }

  add(text: string): void {
    this.pending.push(text);
    this.waiting += text.length;
  }

  get full(): boolean {
    return this.waiting >= PIECE;
  }

  async flush(): Promise<void> {
    if (this.waiting === 0) return;
    const piece = utf8.encode(this.pending.join(''));
    this.pending = [];
    this.waiting = 0;
    this.bytes += piece.length;
    // A Blob per piece moves the bytes out of the worker's heap.
    if (this.stream) await this.stream.write(piece);
    else this.parts.push(new Blob([piece]));
  }

  async close(type: string): Promise<Blob | null> {
    await this.flush();
    if (!this.stream) return new Blob(this.parts, { type });
    // The file takes the place of the one before it only now.
    await this.stream.close();
    return null;
  }

  async abort(): Promise<void> {
    this.parts = [];
    try {
      await this.stream?.abort();
    } catch {
      // It was closed already, or never opened.
    }
  }
}

/** One export under way. */
interface Run {
  h: Host;
  id: number;
  model: Model;
  w: Writing;
  job: ExportJob;
  out: Out;
  revision: number;
  stamp: number;
  /** Rows gone through in the passes before this one, and in all passes. */
  done: number;
  total: number;
  written: number;
  /** Features that aren't in the file. */
  left: number;
  notes: string[];
  stop: boolean;
}

// The export each host is writing, so that a stop finds it.
const running = new WeakMap<Host, Run>();

/** Calls `each` for every row, a slice at a time. */
async function rows(run: Run, each: (row: number) => void): Promise<void> {
  const { model, out, h } = run;
  let last = now();
  for (let row = 0; row < model.count; row++) {
    each(row);
    if (out.full) await out.flush();
    if ((row & 15) === 15 && now() - last >= SLICE_MS) {
      h.post({
        t: 'progress',
        id: run.id,
        done: run.done + row,
        total: run.total,
        features: run.written,
      });
      await h.pause();
      if (run.stop) throw new Stopped();
      // An edit or an option in the middle: the file would be half of each.
      if (h.revision !== run.revision || h.stamp !== run.stamp) throw new Changed();
      last = now();
    }
  }
  run.done += model.count;
}

/** A row's string, or null when it has none: no geometry, or one the encoder refuses. */
function stringOf(run: Run, row: number): string | null {
  try {
    return stringAt(run.model, run.w, row);
  } catch {
    return null;
  }
}

type Any = { type: string; coordinates?: unknown; geometries?: Any[] };

/** A row's geometry: the document's, or with `rounded` what its string holds. */
function geometryOf(run: Run, row: number): Any | null {
  if (run.job.rounded) {
    const s = stringOf(run, row);
    if (s !== null) return run.w.codec.decode(s, OWN);
  }
  return geometryAt(run.model, row);
}

function featureOf(run: Run, row: number): Feature {
  const feature = featureAt(run.model, row);
  if (run.job.rounded && feature.geometry) {
    feature.geometry = geometryOf(run, row) as Feature['geometry'];
  }
  return feature;
}

const propertiesOf = (run: Run, row: number): Record<string, unknown> => {
  const text = run.model.props.get(row);
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
};

/** Says how many features aren't in the file, when some aren't. */
function leftOut(run: Run, why: string): void {
  if (run.left > 0) {
    run.notes.push(
      `${count(run.left, 'feature')} ${why} and ${run.left === 1 ? "isn't" : "aren't"} in the file.`,
    );
  }
}

// GeoJSON, whole and by the line.

async function geojson(run: Run): Promise<void> {
  const { out } = run;
  const indent = run.job.pretty === true;
  out.add(
    indent
      ? '{\n  "type": "FeatureCollection",\n  "features": ['
      : '{"type":"FeatureCollection","features":[',
  );
  await rows(run, (row) => {
    const feature = featureOf(run, row);
    out.add(
      (row === 0 ? '\n' : ',\n') +
        (indent ? `    ${pretty(feature, '    ')}` : JSON.stringify(feature)),
    );
    run.written++;
  });
  out.add(indent ? '\n  ]\n}\n' : '\n]}\n');
}

async function ndjson(run: Run): Promise<void> {
  await rows(run, (row) => {
    run.out.add(`${JSON.stringify(featureOf(run, row))}\n`);
    run.written++;
  });
}

// Strings and values.

async function strings(run: Run): Promise<void> {
  const { out, w } = run;
  // The header of a .geotini file (integrations/gdal/README.md). A file
  // whose strings all carry a check says so, since a reader can't tell a
  // damaged header from a string that was written without one.
  const checked = w.mode === 'options' && w.to.checksum !== undefined;
  out.add(`#geotini crs=EPSG:4326${checked ? ' checksum=required' : ''}\n`);
  await rows(run, (row) => {
    const s = stringOf(run, row);
    if (s === null) run.left++;
    else {
      out.add(`${s}\n`);
      run.written++;
    }
  });
  leftOut(run, run.left === 1 ? 'has no string' : 'have no string');
}

const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));

async function values(run: Run): Promise<void> {
  const { out, w } = run;
  await rows(run, (row) => {
    const s = stringOf(run, row);
    if (s === null) {
      run.left++;
      return;
    }
    let line = '';
    for (const byte of w.codec.toValue(s, OWN)) line += HEX[byte]!;
    out.add(`${line}\n`);
    run.written++;
  });
  leftOut(run, run.left === 1 ? 'has no value' : 'have no value');
}

// CSV.

/**
 * A property as text: text as it is, nothing for null, and JSON for the
 * rest, which for a number or a boolean is the way it is written anyway.
 */
const textOf = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : value === null || value === undefined
      ? ''
      : JSON.stringify(value);

function cell(value: unknown): string {
  const text = textOf(value);
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function csv(run: Run): Promise<void> {
  const { out, model } = run;
  // The columns are every property name there is, in the order they first
  // come: a pass of its own, since the first line of the file has them.
  // The same pass finds out whether any feature has an id: then the file
  // has an `id` column after the strings, and without one it doesn't.
  const keys: string[] = [];
  const seen = new Set<string>();
  const has = { ids: false };
  await rows(run, (row) => {
    if (model.ids?.get(row)) has.ids = true;
    if (model.props.get(row) === '') return;
    for (const key of Object.keys(propertiesOf(run, row))) {
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  });
  // The file's own columns come first. A property with the name of one of
  // them gets a `_` after its name, so that no two columns are called the
  // same, and a note says so.
  const own = has.ids ? ['geotini', 'id'] : ['geotini'];
  const names = [...own];
  const columns = new Map<string, number>();
  for (const key of keys) {
    let name = key;
    while (names.includes(name) || (name !== key && seen.has(name))) name += '_';
    if (name !== key) {
      run.notes.push(
        `The property "${key}" is the column "${name}": the file has a column "${key}" of its own.`,
      );
    }
    columns.set(key, names.length);
    names.push(name);
  }
  out.add(`${names.map(cell).join(',')}\n`);
  await rows(run, (row) => {
    const cells = new Array<string>(names.length).fill('');
    cells[0] = stringOf(run, row) ?? '';
    const id = model.ids?.get(row);
    if (id) cells[1] = cell(JSON.parse(id));
    if (model.props.get(row) !== '') {
      const properties = propertiesOf(run, row);
      for (const key of Object.keys(properties)) cells[columns.get(key)!] = cell(properties[key]);
    }
    // A line with nothing on it isn't a row to a reader.
    out.add(cells.length === 1 && cells[0] === '' ? '""\n' : `${cells.join(',')}\n`);
    run.written++;
  });
}

// WKT.

/** The most numbers a position of the geometry has, from 2 to 4. */
function widest(g: Any): number {
  let most = 2;
  const walk = (list: unknown[]): void => {
    if (typeof list[0] === 'number') {
      if (list.length > most) most = Math.min(4, list.length);
    } else for (const inner of list) walk(inner as unknown[]);
  };
  const visit = (geometry: Any): void => {
    if (geometry.geometries) geometry.geometries.forEach(visit);
    else walk(geometry.coordinates as unknown[]);
  };
  visit(g);
  return most;
}

const DIMENSION = ['', '', '', ' Z', ' ZM'];

/** A geometry as WKT with `d` numbers to a position. A position that has fewer gets 0. */
export function wktOf(g: Any, d = widest(g)): string {
  const position = (p: number[]): string => {
    let text = `${p[0]!} ${p[1]!}`;
    for (let i = 2; i < d; i++) text += ` ${p[i] ?? 0}`;
    return text;
  };
  const list = <T>(items: T[], item: (v: T) => string): string =>
    items.length === 0 ? 'EMPTY' : `(${items.map(item).join(', ')})`;
  const line = (l: number[][]): string => list(l, position);
  const lines = (l: number[][][]): string => list(l, line);
  const head = `${g.type.toUpperCase()}${DIMENSION[d]!} `;
  switch (g.type) {
    case 'Point': {
      const p = g.coordinates as number[];
      return head + list(p.length > 0 ? [p] : [], position);
    }
    case 'MultiPoint':
      return head + list(g.coordinates as number[][], (p) => `(${position(p)})`);
    case 'LineString':
      return head + line(g.coordinates as number[][]);
    case 'MultiLineString':
    case 'Polygon':
      return head + lines(g.coordinates as number[][][]);
    case 'MultiPolygon':
      return head + list(g.coordinates as number[][][][], lines);
    default:
      return head + list(g.geometries ?? [], (member) => wktOf(member, d));
  }
}

async function wkt(run: Run): Promise<void> {
  await rows(run, (row) => {
    const g = geometryOf(run, row);
    if (!g) run.left++;
    else {
      run.out.add(`${wktOf(g)}\n`);
      run.written++;
    }
  });
  leftOut(run, run.left === 1 ? 'has no geometry' : 'have no geometry');
}

// KML and GPX.

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Text for inside an element or an attribute. Characters XML can't hold are dropped. */
const xml = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (c) => ESCAPES[c] ?? '');

/** A geometry as KML. A position's fourth number has no place in it. */
export function kmlOf(g: Any): string {
  const tuples = (l: number[][]): string =>
    `<coordinates>${l.map((p) => p.slice(0, 3).join(',')).join(' ')}</coordinates>`;
  const point = (p: number[]): string => `<Point>${tuples(p.length > 0 ? [p] : [])}</Point>`;
  const line = (l: number[][]): string => `<LineString>${tuples(l)}</LineString>`;
  const polygon = (rings: number[][][]): string =>
    `<Polygon>${rings
      .map((ring, i) => {
        const tag = i === 0 ? 'outerBoundaryIs' : 'innerBoundaryIs';
        return `<${tag}><LinearRing>${tuples(ring)}</LinearRing></${tag}>`;
      })
      .join('')}</Polygon>`;
  const many = (parts: string[]): string => `<MultiGeometry>${parts.join('')}</MultiGeometry>`;
  switch (g.type) {
    case 'Point':
      return point(g.coordinates as number[]);
    case 'MultiPoint':
      return many((g.coordinates as number[][]).map(point));
    case 'LineString':
      return line(g.coordinates as number[][]);
    case 'MultiLineString':
      return many((g.coordinates as number[][][]).map(line));
    case 'Polygon':
      return polygon(g.coordinates as number[][][]);
    case 'MultiPolygon':
      return many((g.coordinates as number[][][][]).map(polygon));
    default:
      return many((g.geometries ?? []).map(kmlOf));
  }
}

async function kml(run: Run): Promise<void> {
  const { out, model } = run;
  out.add(
    '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n',
  );
  let withM = 0;
  await rows(run, (row) => {
    const properties = propertiesOf(run, row);
    let text = '<Placemark>';
    // A Placemark has a name and a description of its own. Everything else
    // a feature has goes into its extended data, as text.
    const own = (key: string): boolean => typeof properties[key] === 'string';
    if (own('name')) text += `<name>${xml(properties.name as string)}</name>`;
    if (own('description')) {
      text += `<description>${xml(properties.description as string)}</description>`;
    }
    const rest = Object.keys(properties).filter(
      (key) => !((key === 'name' || key === 'description') && own(key)),
    );
    if (rest.length > 0) {
      text += `<ExtendedData>${rest
        .map(
          (key) => `<Data name="${xml(key)}"><value>${xml(textOf(properties[key]))}</value></Data>`,
        )
        .join('')}</ExtendedData>`;
    }
    const g = geometryOf(run, row);
    if (g) text += kmlOf(g);
    if (model.stride[row] === 4) withM++;
    out.add(`${text}</Placemark>\n`);
    run.written++;
  });
  out.add('</Document>\n</kml>\n');
  if (withM > 0) {
    run.notes.push(
      `${count(withM, 'feature has', 'features have')} M values, which KML has no place for. They aren't in the file.`,
    );
  }
}

async function gpx(run: Run): Promise<void> {
  const { out } = run;
  out.add(
    '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="geotini playground" xmlns="http://www.topografix.com/GPX/1/1">\n',
  );
  // The elements a waypoint and a track may have, in the order the schema
  // wants them, when the feature has a property of that name with text in it.
  const texts = (properties: Record<string, unknown>, keys: string[]): string =>
    keys
      .map((key) => {
        const value = properties[key];
        const text = key === 'number' && Number.isInteger(value) ? String(value) : value;
        return typeof text === 'string' && text !== '' ? `<${key}>${xml(text)}</${key}>` : '';
      })
      .join('');
  const point = (tag: string, p: number[], inside = ''): string =>
    `<${tag} lat="${p[1]!}" lon="${p[0]!}">${p.length > 2 ? `<ele>${p[2]!}</ele>` : ''}${inside}</${tag}>`;
  // Waypoints come before tracks in a GPX file, so the points go first.
  await rows(run, (row) => {
    const g = geometryOf(run, row);
    if (!g || (g.type !== 'Point' && g.type !== 'MultiPoint')) return;
    const points = g.type === 'Point' ? [g.coordinates as number[]] : (g.coordinates as number[][]);
    const inside = texts(propertiesOf(run, row), ['time', 'name', 'cmt', 'desc', 'src', 'sym', 'type']); // prettier-ignore
    let any = false;
    for (const p of points) {
      if (p.length < 2) continue;
      out.add(`${point('wpt', p, inside)}\n`);
      any = true;
    }
    if (any) run.written++;
    else run.left++;
  });
  await rows(run, (row) => {
    const g = geometryOf(run, row);
    if (g?.type === 'Point' || g?.type === 'MultiPoint') return;
    if (g?.type !== 'LineString' && g?.type !== 'MultiLineString') {
      run.left++;
      return;
    }
    const segments =
      g.type === 'LineString' ? [g.coordinates as number[][]] : (g.coordinates as number[][][]);
    const head = texts(propertiesOf(run, row), ['name', 'cmt', 'desc', 'src', 'number', 'type']);
    out.add(
      `<trk>${head}${segments
        .map((s) => `<trkseg>${s.map((p) => point('trkpt', p)).join('')}</trkseg>`)
        .join('')}</trk>\n`,
    );
    run.written++;
  });
  out.add('</gpx>\n');
  if (run.left > 0) {
    run.notes.push(
      `GPX holds points and lines. ${count(run.left, 'feature is', 'features are')} something else, or nothing, and ${run.left === 1 ? "isn't" : "aren't"} in the file.`,
    );
  }
}

const WRITERS: Record<ExportFormat, [write: (run: Run) => Promise<void>, passes: number]> = {
  geojson: [geojson, 1],
  ndjson: [ndjson, 1],
  geotini: [strings, 1],
  csv: [csv, 2],
  values: [values, 1],
  wkt: [wkt, 1],
  kml: [kml, 1],
  gpx: [gpx, 2],
};

/** Writes the document as a file, or stops the one that is being written. */
export async function exportTo(h: Host, m: Extract<Request, { t: 'export' }>): Promise<void> {
  const answer = (value: Exported | null): void => h.post({ t: 'value', id: m.id, value });
  const before = running.get(h);
  if (m.stop) {
    if (before) before.stop = true;
    answer(null);
    return;
  }
  const { format } = m;
  if (!format) {
    answer({ ok: false, message: 'No format was given.' });
    return;
  }
  if (before) {
    answer({ ok: false, message: 'Another file is still being written.' });
    return;
  }
  const t0 = now();
  const [write, passes] = WRITERS[format];
  const job: ExportJob = { format };
  if (m.pretty) job.pretty = true;
  if (m.rounded) job.rounded = true;
  const run: Run = {
    h,
    id: m.id,
    model: h.model,
    w: h.writing,
    job,
    out: new Out(null),
    revision: h.revision,
    stamp: h.stamp,
    done: 0,
    total: h.model.count * passes,
    written: 0,
    left: 0,
    notes: [],
    stop: false,
  };
  running.set(h, run);
  try {
    if (m.handle) run.out = new Out(await m.handle.createWritable());
    await write(run);
    if (job.rounded && h.sizes && h.sizes.skipped - h.model.stats.empty > 0) {
      run.notes.push(
        'Some features have no string at these options. Their coordinates are in the file as the document has them.',
      );
    }
    const blob = await run.out.close(TYPES[format]);
    answer({
      ok: true,
      blob,
      bytes: run.out.bytes,
      written: run.written,
      notes: run.notes,
      ms: now() - t0,
    });
  } catch (e) {
    await run.out.abort();
    if (e instanceof Stopped) answer({ ok: false, cancelled: true, message: 'Stopped.' });
    else if (e instanceof Changed) {
      answer({
        ok: false,
        message:
          'The document changed while its file was being written, so the file was given up. Nothing was saved.',
      });
    } else {
      answer({
        ok: false,
        message: `The file couldn't be written. The browser says: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  } finally {
    running.delete(h);
  }
}
