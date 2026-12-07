// The data worker's host, run here without a worker: what it answers to
// each request, in the order a page would send them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Polygon } from 'geotini';
import { DEFAULTS as OPTIONS } from '../../src/data/options.ts';
import type { Reply, Row, Summary, TilerData } from '../../src/data/types.ts';
import { codec, host, until } from './helpers.ts';

const BUILDING: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [14.42267, 50.085635],
      [14.422729, 50.085679],
      [14.42269, 50.085718],
      [14.422664, 50.085719],
      [14.422621, 50.085681],
      [14.42267, 50.085635],
    ],
  ],
};
const BUILDING_STRING = 'U6-EgwypdYOSOLEubRTJXU';

type Done = Extract<Reply, { t: 'done'; ok: true }>;
type Failed = Extract<Reply, { t: 'done'; ok: false }>;

const done = (reply: Reply): Done => {
  assert.equal(reply.t, 'done');
  assert.ok((reply as Done).ok, JSON.stringify(reply));
  return reply as Done;
};
const failed = (reply: Reply): Failed => {
  assert.equal(reply.t, 'done');
  assert.ok(!(reply as Failed).ok);
  return reply as Failed;
};
const summaryOf = (reply: Reply): Summary => {
  const summary = done(reply).summary;
  assert.ok(summary);
  return summary;
};

/** Many points as a FeatureCollection text: enough for the sizes to come later. */
function points(n: number): string {
  const features = [];
  for (let i = 0; i < n; i++) {
    features.push({
      type: 'Feature',
      properties: { i, name: `p${i}` },
      geometry: { type: 'Point', coordinates: [(i % 360) - 180 + 0.5, (i % 170) - 85 + 0.25] },
    });
  }
  return JSON.stringify({ type: 'FeatureCollection', features });
}

test('GeoJSON typed in a box: the summary, the sizes and the string come back at once', async () => {
  const { ask } = host();
  const reply = done(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(BUILDING),
      options: OPTIONS,
    }),
  );
  const s = reply.summary;
  assert.ok(s);
  assert.equal(s.revision, 1);
  assert.equal(s.root, 'geometry');
  assert.equal(s.format, 'GeoJSON');
  assert.equal(s.name, null);
  assert.equal(s.features, 1);
  assert.deepEqual(s.types, { Polygon: 1 });
  assert.equal(s.positions, 6);
  assert.deepEqual(s.bounds, [14.422621, 50.085635, 14.422729, 50.085719]);
  // The README's numbers: 22 characters against 165 of GeoJSON.
  assert.deepEqual(s.sizes, {
    chars: 22,
    bytes: 17,
    jsonChars: 165,
    skipped: 0,
    byType: { Polygon: { features: 1, chars: 22, jsonChars: 165 } },
    gzip: null,
  });
  assert.equal(s.stamp, 1);
  assert.equal(s.given, false);
  // The other tab's text is written; the typed one is left alone.
  assert.deepEqual(reply.texts, { geotini: { text: BUILDING_STRING, complete: true, rows: 1 } });
});

test('a string typed in a box gives its GeoJSON, and keeps the string that was typed', async () => {
  const { ask } = host();
  // Not the string the default encoder writes: the canonical one.
  const canonical = codec.encode(BUILDING, { precision: 6, favor: 'size' });
  const reply = done(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geotini',
      text: `${canonical}\n${BUILDING_STRING}`,
      options: OPTIONS,
    }),
  );
  assert.equal(reply.summary?.root, 'geometries');
  assert.equal(reply.summary?.features, 2);
  assert.equal(reply.summary?.sizes?.chars, canonical.length + BUILDING_STRING.length);
  assert.equal(reply.texts.geotini, undefined);
  const features = JSON.parse(reply.texts.geojson?.text ?? '') as {
    features: { geometry: unknown; properties: unknown }[];
  };
  assert.deepEqual(features.features[0], { type: 'Feature', properties: {}, geometry: BUILDING });
  const rows = (await ask({ t: 'rows', id: 2, start: 0, end: 10 })) as { value: Row[] };
  assert.deepEqual(
    rows.value.map((r) => r.string),
    [canonical, BUILDING_STRING],
  );
});

test('text that does not parse says why and leaves the document alone', async () => {
  const { ask } = host();
  summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geotini', text: BUILDING_STRING, options: OPTIONS }),
  );
  const cut = failed(
    await ask({
      t: 'convert',
      id: 2,
      format: 'geotini',
      text: BUILDING_STRING.slice(0, 10),
      options: OPTIONS,
    }),
  );
  assert.equal(cut.problem.code, 'TRUNCATED');
  const bad = failed(
    await ask({
      t: 'convert',
      id: 3,
      format: 'geotini',
      text: 'U6-Egwyp*YOSOLEubRTJXU',
      options: OPTIONS,
    }),
  );
  assert.equal(bad.problem.code, 'BAD_CHARACTER');
  const json = failed(
    await ask({
      t: 'convert',
      id: 4,
      format: 'geojson',
      text: '{"type":"Point","coordinates":[1,',
      options: OPTIONS,
    }),
  );
  assert.match(json.problem.message, /^Not valid JSON\./);
  const type = failed(
    await ask({
      t: 'convert',
      id: 5,
      format: 'geojson',
      text: '{"type":"Feature","geometry":{"type":"Point"}}',
      options: OPTIONS,
    }),
  );
  assert.match(type.problem.message, /^Feature 1: /);
  // The document is still the building.
  const feature = (await ask({ t: 'feature', id: 6, row: 0 })) as { value: { geometry: unknown } };
  assert.deepEqual(feature.value.geometry, BUILDING);
});

test('the precision of the request is the precision of the strings', async () => {
  const { ask } = host();
  const text = JSON.stringify(BUILDING);
  const six = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: OPTIONS }),
  );
  const three = summaryOf(
    await ask({
      t: 'convert',
      id: 2,
      format: 'geojson',
      text,
      options: { ...OPTIONS, precision: 3 },
    }),
  );
  assert.equal(three.revision, 2);
  assert.ok((three.sizes?.chars ?? 0) < (six.sizes?.chars ?? 0));
  assert.equal(
    three.sizes?.jsonChars,
    JSON.stringify(codec.decode(codec.encode(BUILDING, 3))).length,
  );
});

test('a geometry the encoder refuses is counted, and says why', async () => {
  const { ask } = host();
  const text = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: {}, geometry: BUILDING },
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: [
            [1, 2],
            [3, 4, 5],
          ],
        },
      },
      { type: 'Feature', properties: {}, geometry: null },
    ],
  });
  const s = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: OPTIONS }),
  );
  assert.equal(s.empty, 1);
  assert.deepEqual(s.sizes, {
    chars: 22,
    bytes: 17,
    jsonChars: 165,
    skipped: 2,
    refused: 'Dimension mismatch',
    byType: { Polygon: { features: 1, chars: 22, jsonChars: 165 } },
    gzip: null,
  });
  const rows = (await ask({ t: 'rows', id: 2, start: 0, end: 3 })) as { value: Row[] };
  assert.deepEqual(
    rows.value.map((r) => [r.type, r.positions, r.string]),
    [
      ['Polygon', 6, BUILDING_STRING],
      ['LineString', 2, null],
      [null, 0, null],
    ],
  );
});

test('a file: progress while it is read, then the summary, then the sizes', async () => {
  const { ask, replies } = host();
  const text = points(60_000);
  const s = summaryOf(
    await ask({
      t: 'open',
      id: 1,
      blob: new Blob([text]),
      name: 'points.geojson',
      options: OPTIONS,
    }),
  );
  assert.equal(s.name, 'points.geojson');
  assert.equal(s.bytes, text.length);
  assert.equal(s.format, 'GeoJSON');
  assert.equal(s.features, 60_000);
  assert.deepEqual(s.types, { Point: 60_000 });
  assert.deepEqual(s.bounds, [-179.5, -84.75, 179.5, 84.25]);
  // Too many positions to count before answering.
  assert.equal(s.sizes, null);
  const first = done(replies.find((r) => r.t === 'done')!);
  // Too long for a text box: the strings are asked for by range.
  assert.deepEqual(first.texts.geotini, { text: '', complete: false, rows: 0 });
  assert.equal(first.texts.geojson?.complete, false);
  assert.ok((first.texts.geojson?.rows ?? 0) > 10);

  // The sizes arrive in a message of their own, after reports of how far.
  await until(() => replies.some((r) => r.t === 'sizes'));
  const sizes = replies.find((r) => r.t === 'sizes');
  assert.ok(sizes?.t === 'sizes');
  assert.equal(sizes.stamp, 1);
  assert.equal(sizes.sizes.skipped, 0);
  let chars = 0;
  for (let i = 0; i < 60_000; i++) {
    chars += codec.encode(
      { type: 'Point', coordinates: [(i % 360) - 180 + 0.5, (i % 170) - 85 + 0.25] },
      6,
    ).length;
  }
  assert.equal(sizes.sizes.chars, chars);
  assert.equal(sizes.texts.geotini?.complete, false);
  const order = replies.map((r) => r.t);
  assert.ok(order.indexOf('done') < order.indexOf('sizes'));
});

test('a small file has its texts whole, and a big one by range', async () => {
  const { ask } = host();
  const small = done(
    await ask({
      t: 'open',
      id: 1,
      blob: new Blob([points(50)]),
      name: 'small.geojson',
      options: OPTIONS,
    }),
  );
  assert.equal(small.texts.geotini?.complete, true);
  assert.equal(small.texts.geotini?.text.split('\n').length, 50);
  assert.equal(small.texts.geojson?.complete, true);
  assert.equal(
    (JSON.parse(small.texts.geojson?.text ?? '') as { features: unknown[] }).features.length,
    50,
  );

  done(
    await ask({
      t: 'open',
      id: 2,
      blob: new Blob([points(20_000)]),
      name: 'big.geojson',
      options: OPTIONS,
    }),
  );
  const strings = (await ask({
    t: 'text',
    id: 3,
    format: 'geotini',
    start: 19_990,
    end: 20_010,
  })) as { value: string };
  const lines = strings.value.split('\n');
  assert.equal(lines.length, 10);
  assert.deepEqual(codec.decode(lines[9] ?? ''), {
    type: 'Point',
    coordinates: [(19_999 % 360) - 180 + 0.5, (19_999 % 170) - 85 + 0.25],
  });
  const json = (await ask({ t: 'text', id: 4, format: 'geojson', start: 5, end: 7 })) as {
    value: string;
  };
  const part = JSON.parse(json.value) as { features: { properties: { i: number } }[] };
  assert.deepEqual(
    part.features.map((f) => f.properties.i),
    [5, 6],
  );
  const rows = (await ask({ t: 'rows', id: 5, start: 19_998, end: 30_000 })) as { value: Row[] };
  assert.deepEqual(
    rows.value.map((r) => r.row),
    [19_998, 19_999],
  );
  assert.equal(rows.value[1]?.properties, '{"i":19999,"name":"p19999"}');
  assert.equal(
    ((await ask({ t: 'feature', id: 6, row: 20_000 })) as { value: unknown }).value,
    null,
  );
});

test('a file that fails says why and leaves the document alone', async () => {
  const { ask } = host();
  summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geotini', text: BUILDING_STRING, options: OPTIONS }),
  );
  const bad = failed(
    await ask({
      t: 'open',
      id: 2,
      blob: new Blob([
        '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[1]}}]}',
      ]),
      name: 'bad.geojson',
      options: OPTIONS,
    }),
  );
  assert.match(bad.problem.message, /Feature 1: a position is not a list of two or more numbers/);
  assert.equal(bad.cancelled, undefined);
  const feature = (await ask({ t: 'feature', id: 3, row: 0 })) as { value: { geometry: unknown } };
  assert.deepEqual(feature.value.geometry, BUILDING);
});

test('a cancelled file stops, says so, and leaves the document alone', async () => {
  const { host: h, replies } = host();
  await h.handle({
    t: 'convert',
    id: 1,
    format: 'geotini',
    text: BUILDING_STRING,
    options: OPTIONS,
  });
  // Big enough to be read in several chunks, with a pause between them.
  const text = points(200_000);
  assert.ok(text.length > 16 << 20);
  const reading = h.handle({
    t: 'open',
    id: 2,
    blob: new Blob([text]),
    name: 'big.geojson',
    options: OPTIONS,
  });
  for (let i = 0; i < 100_000 && !replies.some((r) => r.t === 'progress'); i++)
    await new Promise((r) => setImmediate(r));
  await h.handle({ t: 'cancel', id: 2 });
  await reading;
  const answer = replies.find((r) => r.t === 'done' && r.id === 2);
  assert.ok(answer?.t === 'done' && !answer.ok && answer.cancelled);
  const progress = replies.filter((r) => r.t === 'progress');
  assert.ok(progress.length >= 1);
  // It stopped early: the last report was not the end of the file.
  const last = progress[progress.length - 1];
  assert.ok(last?.t === 'progress' && last.done < last.total);
  await h.handle({ t: 'feature', id: 3, row: 0 });
  const feature = replies.find((r) => r.t === 'value' && r.id === 3) as {
    value: { geometry: unknown };
  };
  assert.deepEqual(feature.value.geometry, BUILDING);
});

test('clearing leaves no document', async () => {
  const { ask } = host();
  summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geotini', text: BUILDING_STRING, options: OPTIONS }),
  );
  const cleared = done(await ask({ t: 'clear', id: 2 }));
  assert.equal(cleared.summary, null);
  const rows = (await ask({ t: 'rows', id: 3, start: 0, end: 10 })) as { value: Row[] };
  assert.deepEqual(rows.value, []);
});

test('the tiler gets a copy of every document, the one it missed included', async () => {
  const { host: h, ask } = host();
  const sent: Extract<TilerData, { t: 'data' }>[] = [];
  const port = {
    postMessage: (m: TilerData) => {
      if (m.t === 'data') sent.push(m);
    },
  } as unknown as MessagePort;
  summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geotini', text: BUILDING_STRING, options: OPTIONS }),
  );
  // The tiler connects after the first document: it is sent that one.
  await h.handle({ t: 'tiler', port });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.revision, 1);
  assert.equal(sent[0]?.arrays.count, 1);
  assert.equal(sent[0]?.arrays.coords.length, 12);
  summaryOf(
    await ask({
      t: 'convert',
      id: 2,
      format: 'geojson',
      text: '{"type":"Point","coordinates":[1,2]}',
      options: OPTIONS,
    }),
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.revision, 2);
  assert.deepEqual([...(sent[1]?.arrays.coords ?? [])], [1, 2]);
  // A copy: the model's own arrays stay with the host.
  sent[1].arrays.coords[0] = 99;
  const feature = (await ask({ t: 'feature', id: 3, row: 0 })) as {
    value: { geometry: { coordinates: number[] } };
  };
  assert.deepEqual(feature.value.geometry.coordinates, [1, 2]);
  done(await ask({ t: 'clear', id: 4 }));
  assert.equal(sent[2]?.arrays.count, 0);
});

test('TopoJSON and other formats are told from GeoJSON after the text is parsed', async () => {
  const { ask } = host();
  const topology = {
    type: 'Topology',
    objects: { p: { type: 'Point', coordinates: [1, 2] } },
    arcs: [],
  };
  const s = summaryOf(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(topology),
      options: OPTIONS,
    }),
  );
  assert.equal(s.format, 'TopoJSON');
  const wkt = summaryOf(
    await ask({
      t: 'open',
      id: 2,
      blob: new Blob(['POINT (500000 4649776)']),
      name: '',
      options: OPTIONS,
    }),
  );
  assert.equal(wkt.format, 'WKT');
  assert.equal(wkt.name, null);
  // Not degrees: said, and the string is refused by nobody, since the
  // format takes any number that fits.
  assert.match(wkt.notes.join(' '), /outside -180 to 180 or -90 to 90.*expects WGS84/);
});
