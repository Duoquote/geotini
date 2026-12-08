// Edits in the data worker's host: what each one does to the document, its
// summary and its strings, that undo and redo give back exactly what was
// there, and what the tiler is told.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { extract, splice, type Stored } from '../../src/data/edit.ts';
import { Builder, toGeoJson } from '../../src/data/model.ts';
import { DEFAULTS as OPTIONS } from '../../src/data/options.ts';
import type {
  Columns,
  EditOp,
  History,
  Reply,
  Row,
  Sizes,
  Summary,
  TilerData,
} from '../../src/data/types.ts';
import { Tiler } from '../../src/map/tiler.ts';
import { host, until } from './helpers.ts';

type Done = Extract<Reply, { t: 'done'; ok: true }>;

const SQUARE = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
  ],
};
const LINE = {
  type: 'LineString',
  coordinates: [
    [10, 10],
    [11, 11],
    [12, 10],
  ],
};
const POINT = { type: 'Point', coordinates: [20, 20] };

const collection = (features: unknown[]): string =>
  JSON.stringify({ type: 'FeatureCollection', features });
const feature = (geometry: unknown, properties: Record<string, unknown> = {}): unknown => ({
  type: 'Feature',
  properties,
  geometry,
});

/** A host with a document in it, and shorthands for what the tests ask it. */
async function open(text: string, format: 'geojson' | 'geotini' = 'geojson') {
  const { host: h, ask, replies } = host();
  let id = 1;
  const done = (reply: Reply): Done => {
    assert.equal(reply.t, 'done');
    assert.ok((reply as Done).ok, JSON.stringify(reply));
    return reply as Done;
  };
  if (text !== '') done(await ask({ t: 'convert', id: id++, format, text, options: OPTIONS }));
  return {
    h,
    replies,
    ask,
    next: () => id++,
    edit: async (op: EditOp) => done(await ask({ t: 'edit', id: id++, op })),
    fail: async (op: EditOp) => {
      const reply = await ask({ t: 'edit', id: id++, op });
      assert.ok(reply.t === 'done' && !reply.ok);
      return reply.problem.message;
    },
    undo: async () => done(await ask({ t: 'undo', id: id++ })),
    redo: async () => done(await ask({ t: 'redo', id: id++ })),
    /** The document as GeoJSON. */
    json: () => JSON.parse(JSON.stringify(toGeoJson(h.model))) as unknown,
    rows: async (start = 0, end = 1000) =>
      ((await ask({ t: 'rows', id: id++, start, end })) as { value: Row[] }).value,
    type: async (value: string, f: 'geojson' | 'geotini' = 'geojson') =>
      done(await ask({ t: 'convert', id: id++, format: f, text: value, options: OPTIONS })),
  };
}

const summary = (d: Done): Summary => {
  assert.ok(d.summary);
  return d.summary;
};

test('a feature drawn into an empty page is a document of one feature', async () => {
  const d = await open('');
  const reply = await d.edit({ t: 'add', geometry: SQUARE });
  const s = summary(reply);
  assert.equal(s.features, 1);
  assert.equal(s.revision, 1);
  assert.deepEqual(s.types, { Polygon: 1 });
  assert.deepEqual(s.bounds, [0, 0, 4, 4]);
  assert.equal(reply.select, 0);
  assert.deepEqual(reply.history, [1, 0]);
  // Both texts come with the answer, as after typing.
  assert.match(reply.texts.geojson?.text ?? '', /"FeatureCollection"/);
  assert.equal(reply.texts.geotini?.complete, true);
  assert.equal(reply.texts.geotini?.text, (await d.rows())[0]?.string);
  assert.ok(s.sizes && s.sizes.chars > 0);
});

test('adding a feature makes a bare geometry a collection, and undo makes it one again', async () => {
  const d = await open(JSON.stringify(SQUARE));
  const before = d.json();
  assert.equal(d.h.model.root, 'geometry');
  const reply = await d.edit({ t: 'add', geometry: POINT, properties: { name: 'a' } });
  assert.equal(summary(reply).features, 2);
  assert.equal(reply.select, 1);
  assert.deepEqual(
    d.json(),
    collection([feature(SQUARE), feature(POINT, { name: 'a' })]) && {
      type: 'FeatureCollection',
      features: [feature(SQUARE), feature(POINT, { name: 'a' })],
    },
  );
  const undone = await d.undo();
  assert.deepEqual(d.json(), before);
  assert.deepEqual(undone.history, [1, 1]);
  assert.equal(undone.select, null);
  await d.redo();
  assert.equal(d.h.model.count, 2);
});

test('a geometry is replaced, with its properties and id kept', async () => {
  const d = await open(
    collection([
      feature(SQUARE, { a: 1 }),
      { type: 'Feature', id: 'x7', properties: { b: 'two' }, geometry: LINE },
      feature(POINT, { c: true }),
    ]),
  );
  const moved = {
    type: 'LineString',
    coordinates: [
      [10, 10],
      [11, 12],
      [12, 10],
    ],
  };
  const same = await d.edit({ t: 'geometry', row: 1, geometry: moved });
  assert.equal(same.select, 1);
  const json = d.json() as { features: { id?: string; properties: unknown; geometry: unknown }[] };
  assert.deepEqual(json.features[1], {
    type: 'Feature',
    id: 'x7',
    properties: { b: 'two' },
    geometry: moved,
  });
  assert.deepEqual(json.features[0]?.geometry, SQUARE);
  assert.deepEqual(json.features[2]?.geometry, POINT);
  // Another number of positions, and another type.
  const longer = { type: 'MultiPoint', coordinates: [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]] }; // prettier-ignore
  const reply = await d.edit({ t: 'geometry', row: 1, geometry: longer });
  const s = summary(reply);
  assert.deepEqual(s.types, { Point: 1, MultiPoint: 1, Polygon: 1 });
  assert.equal(s.positions, 5 + 5 + 1);
  const after = d.json() as { features: { geometry: unknown; id?: string }[] };
  assert.deepEqual(after.features[1]?.geometry, longer);
  assert.equal(after.features[1]?.id, 'x7');
  assert.deepEqual(after.features[2]?.geometry, POINT);
  await d.undo();
  await d.undo();
  assert.deepEqual((d.json() as { features: { geometry: unknown }[] }).features[1]?.geometry, LINE);
});

test('a geometry that is not one is refused, and nothing changes', async () => {
  const d = await open(collection([feature(SQUARE), feature(POINT)]));
  const before = d.json();
  const revision = d.h.revision;
  assert.match(
    await d.fail({ t: 'geometry', row: 0, geometry: { type: 'Polygon', coordinates: [[['a']]] } }),
    /position|number/,
  );
  assert.match(await d.fail({ t: 'geometry', row: 9, geometry: POINT }), /no feature 10/);
  assert.match(await d.fail({ t: 'delete', rows: [0, 5] }), /no feature 6/);
  assert.deepEqual(d.json(), before);
  assert.equal(d.h.revision, revision);
  assert.deepEqual(d.h.past.length, 1);
});

test('a property is set, changed and removed, and the map is told nothing moved', async () => {
  const d = await open(collection([feature(SQUARE, { a: 1 }), feature(POINT)]));
  const sent: TilerData[] = [];
  await d.h.handle({
    t: 'tiler',
    port: { postMessage: (m: TilerData) => void sent.push(m) } as unknown as MessagePort,
  });
  sent.length = 0;
  const props = (row: number): unknown =>
    (d.json() as { features: { properties: unknown }[] }).features[row]?.properties;
  const reply = await d.edit({ t: 'property', row: 0, key: 'name', value: 'one' });
  assert.deepEqual(props(0), { a: 1, name: 'one' });
  assert.equal(reply.select, 0);
  // The revision moves on, and the tiler hears that its tiles are still right.
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { t: 'patch', revision: summary(reply).revision, same: true });
  await d.edit({ t: 'property', row: 0, key: 'a', value: { deep: [1, 2] } });
  assert.deepEqual(props(0), { a: { deep: [1, 2] }, name: 'one' });
  await d.edit({ t: 'property', row: 1, key: 'n', value: null });
  assert.deepEqual(props(1), { n: null });
  await d.edit({ t: 'property', row: 0, key: 'a', remove: true });
  assert.deepEqual(props(0), { name: 'one' });
  await d.edit({ t: 'property', row: 0, key: 'name', remove: true });
  assert.deepEqual(props(0), {});
  for (let i = 0; i < 5; i++) await d.undo();
  assert.deepEqual(props(0), { a: 1 });
  assert.deepEqual(props(1), {});
  // Undo of a property is no news for the map either.
  assert.ok(sent.every((m) => m.t === 'patch' && m.same));
});

test('a property on a bare geometry makes it a Feature', async () => {
  const d = await open(JSON.stringify(POINT));
  await d.edit({ t: 'property', row: 0, key: 'k', value: 1 });
  assert.deepEqual(d.json(), { type: 'Feature', properties: { k: 1 }, geometry: POINT });
  await d.undo();
  assert.deepEqual(d.json(), POINT);
});

test('features are deleted, and undo puts each back in its row', async () => {
  const features = [
    feature(SQUARE, { n: 0 }),
    { type: 'Feature', id: 5, properties: { n: 1 }, geometry: LINE },
    feature(null, { n: 2 }),
    feature(POINT, { n: 3 }),
    feature(LINE, { n: 4 }),
  ];
  const d = await open(collection(features));
  const before = d.json();
  const reply = await d.edit({ t: 'delete', rows: [1, 3, 2] });
  assert.equal(reply.select, null);
  const s = summary(reply);
  assert.equal(s.features, 2);
  assert.equal(s.empty, 0);
  assert.deepEqual(s.types, { LineString: 1, Polygon: 1 });
  assert.deepEqual(s.bounds, [0, 0, 12, 11]);
  assert.deepEqual(
    (d.json() as { features: { properties: { n: number } }[] }).features.map((f) => f.properties.n),
    [0, 4],
  );
  const undone = await d.undo();
  assert.deepEqual(d.json(), before);
  assert.deepEqual(summary(undone).bounds, [0, 0, 20, 20]);
  await d.redo();
  assert.equal(d.h.model.count, 2);
  // The last feature goes too: no document is left, and undo has it back.
  const empty = await d.edit({ t: 'delete', rows: [0, 1] });
  assert.equal(empty.summary, null);
  assert.deepEqual(empty.history, [3, 0]);
  await d.undo();
  await d.undo();
  assert.deepEqual(d.json(), before);
});

test('undo and redo walk through a mix of edits and back', async () => {
  const d = await open(collection([feature(SQUARE, { a: 1 })]));
  const states = [d.json()];
  const ops: EditOp[] = [
    { t: 'add', geometry: LINE },
    { t: 'property', row: 1, key: 'name', value: 'line' },
    { t: 'geometry', row: 0, geometry: POINT },
    { t: 'add', geometry: SQUARE, properties: { z: 1 } },
    { t: 'delete', rows: [1] },
    { t: 'geometry', row: 1, geometry: LINE },
  ];
  for (const op of ops) {
    await d.edit(op);
    states.push(d.json());
  }
  for (let i = ops.length - 1; i >= 0; i--) {
    const reply = await d.undo();
    assert.deepEqual(d.json(), states[i], `undo to state ${i}`);
    assert.deepEqual(reply.history, [i + 1, ops.length - i]);
  }
  for (let i = 1; i <= ops.length; i++) {
    await d.redo();
    assert.deepEqual(d.json(), states[i], `redo to state ${i}`);
  }
  // Nothing left to do again: an answer, and no change.
  const revision = d.h.revision;
  const reply = await d.redo();
  assert.equal(d.h.revision, revision);
  assert.deepEqual(reply.texts, {});
  // A new edit after an undo drops what could be done again.
  await d.undo();
  const edited = await d.edit({ t: 'add', geometry: POINT });
  assert.deepEqual(edited.history, [ops.length + 1, 0]);
});

test('text that replaces the document is one step of undo, and a burst of typing is one', async () => {
  const d = await open('');
  await d.type(JSON.stringify(POINT));
  await d.type(JSON.stringify(LINE));
  const typed = await d.type(JSON.stringify(SQUARE));
  // Three texts within a second of each other: one step, back to nothing.
  assert.deepEqual(typed.history, [1, 0]);
  await d.edit({ t: 'add', geometry: POINT });
  const again = await d.type(collection([feature(LINE)]));
  assert.deepEqual(again.history, [3, 0]);
  let reply = await d.undo();
  assert.deepEqual(reply.select, null);
  assert.equal(summary(reply).features, 2);
  assert.match(reply.texts.geojson?.text ?? '', /"Polygon"/);
  await d.undo();
  assert.deepEqual(d.json(), SQUARE);
  reply = await d.undo();
  assert.equal(reply.summary, null);
  assert.deepEqual(reply.history, [0, 3]);
  await d.redo();
  assert.deepEqual(d.json(), SQUARE);
  await d.redo();
  reply = await d.redo();
  assert.deepEqual(d.json(), { type: 'FeatureCollection', features: [feature(LINE)] });
  assert.deepEqual(reply.history, [3, 0]);
});

test('a file and a cleared page are steps of undo, and a big document is not kept', async () => {
  const d = await open(JSON.stringify(SQUARE));
  await d.ask({ t: 'clear', id: d.next() });
  await d.undo();
  assert.deepEqual(d.json(), SQUARE);
  // 130,000 points are 260,000 numbers: over what a step may hold.
  const many = [];
  for (let i = 0; i < 130_000; i++)
    many.push(`{"type":"Point","coordinates":[${i % 90},${i % 80}]}`);
  const blob = new Blob([many.join('\n')]);
  await d.ask({ t: 'open', id: d.next(), blob, name: 'many.ndjson', options: OPTIONS });
  assert.equal(d.h.model.count, 130_000);
  assert.equal(d.h.past.length, 2);
  const reply = await d.type(JSON.stringify(POINT));
  // The big one was dropped, and with it everything before it.
  assert.deepEqual(reply.history, [0, 0]);
});

test('documents kept for undo are bounded too, before any edit', async () => {
  // 50,000 positions each: 0.8 MB of coordinates a document.
  const line: number[][] = [];
  for (let i = 0; i < 50_000; i++) line.push([i / 1000, (i % 90) / 2]);
  const d = await open(JSON.stringify({ type: 'LineString', coordinates: line }));
  for (let i = 0; i < 60; i++) {
    line[0] = [i / 10, 0];
    const blob = new Blob([JSON.stringify({ type: 'LineString', coordinates: line })]);
    await d.ask({ t: 'open', id: d.next(), blob, name: 'line.geojson', options: OPTIONS });
  }
  let bytes = 0;
  for (const e of d.h.past) if ('swap' in e) bytes += e.swap[0].coords.byteLength;
  assert.ok(bytes <= 32e6, String(bytes));
  assert.ok(d.h.past.length >= 30 && d.h.past.length <= 40, String(d.h.past.length));
  // The newest of them is still there to go back to.
  await d.undo();
  assert.equal(d.h.model.coords[0], 5.8);
});

test('undo holds what changed, not copies, and forgets the oldest steps', async () => {
  const d = await open(collection([feature(SQUARE), feature(LINE)]));
  for (let i = 0; i < 230; i++) {
    await d.edit({ t: 'property', row: i % 2, key: 'i', value: i });
  }
  assert.equal(d.h.past.length, 200);
  const step = d.h.past[199];
  assert.ok(step && 'undo' in step);
  // One feature each way, a few hundred bytes.
  assert.equal(step.undo.length, 1);
  assert.equal(step.undo[0]?.insert.length, 1);
  assert.ok(step.bytes < 2000, String(step.bytes));
  // A big geometry edited over and over stays under the cap in bytes.
  const ring: number[][] = [];
  for (let i = 0; i < 100_000; i++) ring.push([i / 1000, (i % 100) / 100]);
  ring.push(ring[0]!);
  for (let i = 0; i < 12; i++) {
    ring[5] = [0.005, i / 100];
    await d.edit({ t: 'geometry', row: 0, geometry: { type: 'Polygon', coordinates: [ring] } });
  }
  let bytes = 0;
  for (const e of d.h.past) if ('bytes' in e) bytes += e.bytes;
  assert.ok(bytes <= 32e6 + 5e6, String(bytes));
  assert.ok(d.h.past.length < 20);
  // And the steps that are left still undo.
  const before = d.h.model.coords.slice(0, 20);
  await d.undo();
  assert.notDeepEqual(d.h.model.coords.slice(0, 20), before);
});

test('strings that were pasted stay as pasted, except the one whose geometry changed', async () => {
  // The second string is the building at precision 6, the first a point.
  const d = await open('DZqSC6hPP\nU6-EgwypdYOSOLEubRTJXU', 'geotini');
  const before = await d.rows();
  assert.equal(before[1]?.string, 'U6-EgwypdYOSOLEubRTJXU');
  const reply = await d.edit({ t: 'geometry', row: 0, geometry: POINT });
  const rows = await d.rows();
  assert.equal(rows[1]?.string, 'U6-EgwypdYOSOLEubRTJXU');
  assert.notEqual(rows[0]?.string, 'DZqSC6hPP');
  assert.equal(summary(reply).given, true);
  assert.equal(reply.texts.geotini?.text, `${rows[0]?.string}\nU6-EgwypdYOSOLEubRTJXU`);
  await d.undo();
  assert.deepEqual(await d.rows(), before);
});

test('the sizes of a big document follow an edit, and are what a full count gives', async () => {
  const features = [];
  for (let i = 0; i < 20_000; i++) {
    const x = (i % 200) / 10;
    const y = Math.floor(i / 200) / 10;
    features.push(
      feature(
        i % 3 === 0
          ? { type: 'Point', coordinates: [x, y] }
          : { type: 'LineString', coordinates: [[x, y], [x + 0.05, y + 0.05], [x + 0.1, y]] }, // prettier-ignore
        { i },
      ),
    );
  }
  const d = await open(collection(features));
  await until(() => d.replies.some((r) => r.t === 'gzip'));
  const first = d.h.sizes;
  assert.ok(first?.gzip);
  const stamp = d.h.stamp;
  const posted = d.replies.length;
  const reply = await d.edit({ t: 'geometry', row: 7, geometry: SQUARE });
  // The answer has the sizes already: nothing is counted again.
  const s = summary(reply);
  assert.equal(s.stamp, stamp + 1);
  assert.ok(s.sizes);
  assert.equal(s.sizes.gzip, null);
  assert.ok(!d.replies.slice(posted).some((r) => r.t === 'sizing' || r.t === 'sizes'));
  await d.edit({ t: 'delete', rows: [0, 19_999] });
  await d.edit({ t: 'add', geometry: LINE, properties: { name: 'new' } });
  await d.edit({ t: 'geometry', row: 100, geometry: null });
  await d.undo();
  const kept = d.h.sizes;
  assert.ok(kept);
  // The same document counted from nothing.
  const fresh = await open(JSON.stringify(d.json()));
  await until(() => fresh.h.sizes !== null);
  const strip = (z: Sizes | null): unknown => ({ ...z, gzip: null });
  assert.deepEqual(strip(kept), strip(fresh.h.sizes));
  assert.deepEqual(d.h.model.stats, fresh.h.model.stats);
  // The sizes through gzip follow a moment after the last edit.
  await until(() => d.h.sizes?.gzip != null);
  await until(() => fresh.h.sizes?.gzip != null);
  assert.deepEqual(d.h.sizes?.gzip, fresh.h.sizes?.gzip);
});

/** The ids and geometries of a tile's layers. */
function read(bytes: Uint8Array | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!bytes) return out;
  const tile = new VectorTile(new PbfReader(bytes));
  for (const [name, layer] of Object.entries(tile.layers)) {
    const list: string[] = [];
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      list.push(`${f.id}:${JSON.stringify(f.loadGeometry())}`);
    }
    out[name] = list.sort();
  }
  return out;
}

test('the tiler is told what an edit changed, and its tiles are those of the new document', async () => {
  // Over 30,000 positions, so the edits go as patches.
  const features = [];
  for (let i = 0; i < 12_000; i++) {
    const x = (i % 120) / 4 - 15;
    const y = Math.floor(i / 120) / 4 - 12;
    const g =
      i % 3 === 0
        ? { type: 'Point', coordinates: [x, y] }
        : i % 3 === 1
          ? { type: 'LineString', coordinates: [[x, y], [x + 0.1, y + 0.1], [x + 0.2, y]] } // prettier-ignore
          : { type: 'Polygon', coordinates: [[[x, y], [x + 0.2, y], [x + 0.2, y + 0.2], [x, y + 0.2], [x, y]]] }; // prettier-ignore
    features.push(feature(g));
  }
  const d = await open(collection(features));
  let tiler: Tiler | null = null;
  const sent: TilerData[] = [];
  const port = {
    postMessage: (m: TilerData) => {
      sent.push(m);
      if (m.t === 'data') tiler = new Tiler(m.arrays);
      else if (!m.same) tiler?.patch(m.remap ?? null, m.extra ? new Tiler(m.extra, m.ids) : null);
    },
  } as unknown as MessagePort;
  await d.h.handle({ t: 'tiler', port });
  const TILES = [
    [0, 0, 0],
    [4, 7, 7],
    [5, 15, 15],
    [7, 62, 63],
    [9, 250, 252],
    [16, 32768, 32768],
    [16, 32951, 32582],
    [16, 30128, 34875],
  ] as const;
  const check = (label: string): void => {
    const fresh = new Tiler(d.h.model);
    for (const [z, x, y] of TILES) {
      const where = `${label}, tile ${z}/${x}/${y}`;
      const got = read(tiler!.tile(z, x, y));
      const want = read(fresh.tile(z, x, y));
      assert.ok(JSON.stringify(got.shape) === JSON.stringify(want.shape), `shapes: ${where}`);
      const a = got.point0 ?? got.point1 ?? [];
      const b = want.point0 ?? want.point1 ?? [];
      // Below zoom 16 a tile keeps one point of every 2 by 2 px. Which one
      // may differ, since the patch's points go first: how many may not.
      if (z < 16) assert.equal(a.length, b.length, `points: ${where}`);
      else assert.ok(JSON.stringify(a) === JSON.stringify(b), `points: ${where}`);
    }
  };
  check('start');
  const steps: [string, EditOp][] = [
    ['a line moved', { t: 'geometry', row: 4, geometry: { type: 'LineString', coordinates: [[-3, -3], [-2.5, -2], [-2, -3]] } }], // prettier-ignore
    ['a point moved', { t: 'geometry', row: 6000, geometry: { type: 'Point', coordinates: [1.01, 1.02] } }], // prettier-ignore
    ['a polygon drawn', { t: 'add', geometry: SQUARE }],
    ['a point drawn', { t: 'add', geometry: { type: 'Point', coordinates: [-14.5, -11.5] } }],
    ['features deleted', { t: 'delete', rows: [0, 1, 2, 5999, 11_999] }],
    ['a polygon made a collection', { t: 'geometry', row: 50, geometry: { type: 'GeometryCollection', geometries: [POINT, LINE] } }], // prettier-ignore
    ['the drawn polygon reshaped', { t: 'geometry', row: 11_995, geometry: LINE }],
  ];
  for (const [label, op] of steps) {
    const count = sent.length;
    await d.edit(op);
    // One message an edit, and it isn't the document.
    assert.equal(sent.length, count + 1, label);
    assert.equal(sent[count]?.t, 'patch', label);
    check(label);
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    await d.undo();
    check(`undo of ${steps[i]![0]}`);
  }
  assert.ok(sent.slice(1).every((m) => m.t === 'patch'));
  await d.redo();
  await d.redo();
  check('redo');
  // A small document isn't patched: it is quicker to send it.
  const small = await open(collection([feature(SQUARE)]));
  const got: TilerData[] = [];
  await small.h.handle({
    t: 'tiler',
    port: { postMessage: (m: TilerData) => void got.push(m) } as unknown as MessagePort,
  });
  await small.edit({ t: 'add', geometry: POINT });
  assert.deepEqual(
    got.map((m) => m.t),
    ['data', 'data'],
  );
});

test('after many changes the tiler gets the document again', async () => {
  const features = [];
  for (let i = 0; i < 31_000; i++) features.push(feature({ type: 'Point', coordinates: [i % 100, (i / 100) % 80] })); // prettier-ignore
  const d = await open(collection(features));
  const sent: string[] = [];
  await d.h.handle({
    t: 'tiler',
    port: { postMessage: (m: TilerData) => void sent.push(m.t) } as unknown as MessagePort,
  });
  for (let i = 0; i < 2002; i++) await d.edit({ t: 'add', geometry: POINT });
  assert.equal(sent.filter((t) => t === 'data').length, 2);
  assert.equal(sent[2001], 'data');
  assert.equal(sent[2002], 'patch');
});

test('splice and extract keep every array of the model in step', () => {
  const b = new Builder();
  b.add(SQUARE, { a: 1 }, 'one');
  b.add(null, { b: 2 });
  b.add({ type: 'Point', coordinates: [1, 2, 3] }, undefined, 7);
  b.add({ type: 'MultiPolygon', coordinates: [SQUARE.coordinates, SQUARE.coordinates] });
  const m = b.finish('collection');
  const item: Stored = { geometry: LINE, props: '{"x":"é"}', id: '"new"', string: '' };
  const next = splice(m, 1, 2, [item, { ...item, geometry: null, props: '', id: '' }, item]);
  assert.equal(next.count, 5);
  assert.deepEqual(toGeoJson(next), {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', id: 'one', properties: { a: 1 }, geometry: SQUARE },
      { type: 'Feature', id: 'new', properties: { x: 'é' }, geometry: LINE },
      { type: 'Feature', properties: {}, geometry: null },
      { type: 'Feature', id: 'new', properties: { x: 'é' }, geometry: LINE },
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'MultiPolygon', coordinates: [SQUARE.coordinates, SQUARE.coordinates] },
      },
    ],
  });
  assert.deepEqual(next.stats, {
    positions: 5 + 3 + 3 + 10,
    bounds: [0, 0, 12, 11],
    empty: 1,
    types: { LineString: 2, Polygon: 1, MultiPolygon: 1 },
    hasZ: false,
    hasM: false,
    trimmed: 0,
  });
  // The model it was made from is as it was.
  assert.equal(m.count, 4);
  assert.equal(m.stats.hasZ, true);
  const part = extract(next, [3, 0]);
  const again = new Builder();
  again.add(LINE);
  again.add(SQUARE);
  const want = again.finish('collection');
  assert.deepEqual([...part.coords], [...want.coords]);
  assert.deepEqual([...part.start], [...want.start]);
  assert.deepEqual([...part.shape], [...want.shape]);
  assert.deepEqual([...part.shapeStart], [...want.shapeStart]);
  assert.deepEqual([...part.type], [...want.type]);
});

test('a geometry of the same size is written in place only when no step of undo holds the arrays', async () => {
  const d = await open(collection([feature(SQUARE), feature(LINE)]));
  const typed = d.h.model.coords;
  const moved = { type: 'LineString', coordinates: [[10, 10], [11, 15], [12, 10]] }; // prettier-ignore
  await d.edit({ t: 'geometry', row: 1, geometry: moved });
  // The document that was typed is a step of undo: its arrays are left alone.
  assert.notEqual(d.h.model.coords, typed);
  assert.equal(typed[13], 11);
  const own = d.h.model.coords;
  await d.edit({ t: 'geometry', row: 1, geometry: LINE });
  assert.equal(d.h.model.coords, own);
  await d.undo();
  await d.undo();
  await d.undo();
  assert.equal(d.h.model.count, 0);
  // The document that comes back was held by a step: it isn't written over.
  await d.redo();
  const back = d.h.model.coords;
  assert.equal(back[13], 11);
  await d.edit({ t: 'geometry', row: 1, geometry: moved });
  assert.notEqual(d.h.model.coords, back);
  assert.equal(back[13], 11);
  assert.equal(d.h.model.coords[13], 15);
});

test('the property names are counted, and follow the edits', async () => {
  const d = await open(
    collection([
      feature(SQUARE, { name: 'a', height: 3 }),
      feature(POINT, { name: 'b' }),
      feature(LINE),
      feature(POINT, { kind: 'x', name: 'c' }),
    ]),
  );
  const columns = async (): Promise<Columns['keys']> =>
    ((await d.ask({ t: 'columns', id: d.next() })) as { value: Columns }).value.keys;
  assert.deepEqual(await columns(), [['name', 3], ['height', 1], ['kind', 1]]); // prettier-ignore
  await d.edit({ t: 'property', row: 2, key: 'kind', value: 'y' });
  await d.edit({ t: 'property', row: 0, key: 'height', remove: true });
  await d.edit({ t: 'add', geometry: POINT, properties: { fresh: 1 } });
  assert.deepEqual(await columns(), [['name', 3], ['kind', 2], ['fresh', 1]]); // prettier-ignore
  await d.edit({ t: 'delete', rows: [3] });
  assert.deepEqual(await columns(), [['name', 2], ['kind', 1], ['fresh', 1]]); // prettier-ignore
  await d.undo();
  await d.undo();
  assert.deepEqual(await columns(), [['name', 3], ['kind', 2]]); // prettier-ignore
  // Another document: counted again.
  await d.type(collection([feature(POINT, { only: 1 })]));
  assert.deepEqual(await columns(), [['only', 1]]);
});

test('the rows in the order of a property: numbers, then text, then the rest, nothing last', async () => {
  const values = [3, 'b', undefined, 1, 'A', null, true, 2, 'c', { o: 1 }];
  const d = await open(
    collection(values.map((v) => feature(POINT, v === undefined ? { other: 1 } : { v }))),
  );
  const order = async (desc: boolean): Promise<number[]> => [
    ...((await d.ask({ t: 'order', id: d.next(), key: 'v', desc })) as { value: Uint32Array })
      .value,
  ];
  assert.deepEqual(await order(false), [3, 7, 0, 4, 1, 8, 6, 9, 2, 5]);
  assert.deepEqual(await order(true), [9, 6, 8, 1, 4, 0, 7, 3, 2, 5]);
  const picked = (await d.ask({ t: 'pick', id: d.next(), rows: [7, 0, 99] })) as { value: Row[] };
  assert.deepEqual(
    picked.value.map((r) => [r.row, r.properties]),
    [
      [7, '{"v":2}'],
      [0, '{"v":3}'],
    ],
  );
});

test('every answer about the document says what can be undone', async () => {
  const d = await open(JSON.stringify(SQUARE));
  const history = (): History | undefined =>
    d.replies.filter((r) => r.t === 'done' && r.ok).at(-1)!.history;
  assert.deepEqual(history(), [1, 0]);
  await d.ask({ t: 'options', id: d.next(), options: { ...OPTIONS, precision: 3 } });
  assert.deepEqual(history(), [1, 0]);
  await d.edit({ t: 'add', geometry: POINT });
  await d.undo();
  await d.ask({ t: 'options', id: d.next(), options: OPTIONS });
  assert.deepEqual(history(), [1, 1]);
});
