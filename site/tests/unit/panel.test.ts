// The geotini panel's logic, in the data worker's host: the options, what
// they write and read, the canonical spelling, the binary form and the
// place of a refusal. Each is checked against the library itself, and
// against the conformance vectors in vectors/, sent through the same path
// a text box takes. That is the proof that the panel shows what the
// library does.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { Geometry, GeotiniErrorCode, LineString, Polygon } from 'geotini';
import { locate, settingsOf } from '../../src/data/inspect.ts';
import {
  DEFAULTS,
  decodeOptions,
  encodeOptions,
  normalize,
  sameDecoding,
  sameEncoding,
  settingsText,
  target,
  type Options,
} from '../../src/data/options.ts';
import {
  FORM_TEXT,
  ROW_STRING,
  type Inspection,
  type Reply,
  type Row,
  type Summary,
} from '../../src/data/types.ts';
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
// What the default encoder writes for it at precision 6, and the canonical one.
const BUILDING_STRING = 'U6-EgwypdYOSOLEubRTJXU';
const BUILDING_CANONICAL = 'U6-EgwypdYOqxspxuFmpao';

const TRACK: LineString = {
  type: 'LineString',
  coordinates: [
    [7.65861, 45.97637, 2582.4],
    [7.65912, 45.97689, 2596.1],
    [7.65987, 45.97722, 2611.8],
  ],
};

type Done = Extract<Reply, { t: 'done'; ok: true }>;
type Failed = Extract<Reply, { t: 'done'; ok: false }>;

const done = (reply: Reply): Done => {
  assert.equal(reply.t, 'done');
  assert.ok((reply as Done).ok, JSON.stringify(reply));
  return reply as Done;
};
const failed = (reply: Reply): Failed => {
  assert.equal(reply.t, 'done');
  assert.ok(!(reply as Failed).ok, 'expected a refusal');
  return reply as Failed;
};
const summaryOf = (reply: Reply): Summary => {
  const summary = done(reply).summary;
  assert.ok(summary);
  return summary;
};
// The type is what the caller says the request answers with.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
const valueOf = <T>(reply: Reply): T => {
  assert.equal(reply.t, 'value');
  return (reply as { value: T }).value;
};

const with_ = (patch: Partial<Options>): Options => ({ ...DEFAULTS, ...patch });

interface Vectors<T> {
  cases: T[];
}
const vectors = <T>(name: string): T[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../vectors/${name}.json`, import.meta.url), 'utf8'),
    ) as Vectors<T>
  ).cases;

/** Every `step`th case: the files have thousands, and each kind of case comes in runs. */
const sample = <T>(cases: T[], step: number): T[] => cases.filter((_, i) => i % step === 0);

interface LibraryOptions {
  precision?: number;
  zPrecision?: number;
  mPrecision?: number;
  checksum?: boolean | 'short';
  favor?: 'size' | 'speed';
  maxLength?: number;
  maxPositions?: number;
}

/** A vector's options, as the options of the panel. */
function panelOptions(o: LibraryOptions = {}): Options {
  return with_({
    precision: o.precision ?? 5,
    zPrecision: o.zPrecision ?? null,
    mPrecision: o.mPrecision ?? null,
    check: o.checksum === true ? 'full' : o.checksum === 'short' ? 'short' : 'none',
    encoder: o.favor ?? 'default',
  });
}

/** What a vector asks of the decoder, as the options of the panel. */
function panelDecoding(o: LibraryOptions = {}): Options {
  return with_({
    requireCheck: o.checksum !== undefined && o.checksum !== false,
    maxLength: o.maxLength ?? null,
    maxPositions: o.maxPositions ?? null,
  });
}

test('stored options: anything that is not one of its values takes its default', () => {
  assert.deepEqual(normalize(null), DEFAULTS);
  assert.deepEqual(normalize('6'), DEFAULTS);
  assert.deepEqual(normalize({}), DEFAULTS);
  assert.equal(DEFAULTS.precision, 6);
  const stored = with_({
    precision: 15,
    zPrecision: 0,
    mPrecision: 3,
    check: 'full',
    encoder: 'size',
    requireCheck: true,
    maxLength: 4096,
    maxPositions: 0,
  });
  // What was stored comes back as it was, through JSON.
  assert.deepEqual(normalize(JSON.parse(JSON.stringify(stored))), stored);
  assert.deepEqual(
    normalize({
      precision: 16,
      zPrecision: -1,
      mPrecision: 2.5,
      check: 'crc',
      encoder: 'fast',
      requireCheck: 'yes',
      maxLength: -1,
      maxPositions: Infinity,
    }),
    DEFAULTS,
  );
});

test('the options are the options of the library, and it takes every one of them', () => {
  assert.deepEqual(encodeOptions(DEFAULTS), { precision: 6 });
  assert.deepEqual(decodeOptions(DEFAULTS), {});
  const all = with_({
    precision: 7,
    zPrecision: 1,
    mPrecision: 0,
    check: 'short',
    encoder: 'size',
    requireCheck: true,
    maxLength: 100,
    maxPositions: 50,
  });
  assert.deepEqual(target(all), { precision: 7, zPrecision: 1, mPrecision: 0, checksum: 'short' });
  assert.deepEqual(encodeOptions(all), { ...target(all), favor: 'size' });
  assert.deepEqual(encodeOptions(with_({ check: 'full', encoder: 'speed' })), {
    precision: 6,
    checksum: true,
    favor: 'speed',
  });
  assert.deepEqual(decodeOptions(all), { checksum: true, maxLength: 100, maxPositions: 50 });
  // No combination is refused as an option: 16 precisions, each kind of
  // check and each encoder, with Z and M precisions at both ends.
  for (let precision = 0; precision <= 15; precision++) {
    for (const check of ['none', 'short', 'full'] as const) {
      for (const encoder of ['default', 'speed', 'size'] as const) {
        const o = with_({ precision, check, encoder, zPrecision: 15 - precision, mPrecision: 0 });
        // Small numbers: at 15 decimals a coordinate of 2 is past what a string holds.
        const s = codec.encode({ type: 'Point', coordinates: [1, 0.5, 0.25, 4] }, encodeOptions(o));
        assert.deepEqual(settingsOf(s), {
          precision,
          zPrecision: 15 - precision,
          mPrecision: 0,
          check,
        });
        assert.equal(codec.canonical(s, { to: target(o) }), codec.canonical(s));
        assert.doesNotThrow(() => codec.decode(s, decodeOptions(o)));
      }
    }
  }
  assert.ok(sameEncoding(DEFAULTS, with_({ maxPositions: 5 })));
  assert.ok(!sameEncoding(DEFAULTS, with_({ precision: 5 })));
  assert.ok(!sameEncoding(DEFAULTS, with_({ zPrecision: 6 })));
  assert.ok(sameDecoding(DEFAULTS, with_({ precision: 5, encoder: 'size' })));
  assert.ok(!sameDecoding(DEFAULTS, with_({ requireCheck: true })));
  assert.equal(settingsText(settingsOf(BUILDING_STRING)), 'precision 6, no check');
  assert.equal(
    settingsText({ precision: 6, zPrecision: 1, mPrecision: null, check: 'short' }),
    'precision 6, 1 for Z, short check',
  );
});

test('an option that changes writes the strings again, without a new document', async () => {
  const { ask, replies } = host();
  const first = summaryOf(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(BUILDING),
      options: DEFAULTS,
    }),
  );
  assert.equal(first.sizes?.chars, 22);
  const cases: [Partial<Options>, Parameters<typeof codec.encode>[1]][] = [
    [{ precision: 5 }, { precision: 5 }],
    [{ precision: 0 }, { precision: 0 }],
    [{ precision: 8 }, { precision: 8 }],
    [{ check: 'short' }, { precision: 6, checksum: 'short' }],
    [{ check: 'full' }, { precision: 6, checksum: true }],
    [{ encoder: 'size' }, { precision: 6, favor: 'size' }],
    [{ encoder: 'speed' }, { precision: 6, favor: 'speed' }],
    [
      { precision: 7, check: 'full', encoder: 'size' },
      { precision: 7, checksum: true, favor: 'size' },
    ],
  ];
  let id = 2;
  let stamp = first.stamp;
  for (const [patch, library] of cases) {
    const reply = done(await ask({ t: 'options', id: id++, options: with_(patch) }));
    const expected = codec.encode(BUILDING, library);
    assert.deepEqual(reply.texts, { geotini: { text: expected, complete: true, rows: 1 } });
    const s = reply.summary;
    assert.ok(s);
    // The same document, so the map has nothing to draw again. New strings.
    assert.equal(s.revision, first.revision);
    assert.equal(s.stamp, ++stamp);
    assert.equal(s.sizes?.chars, expected.length);
    assert.equal(s.sizes?.bytes, codec.encodeValue(BUILDING, library).length);
    assert.equal(s.sizes?.jsonChars, JSON.stringify(codec.decode(expected)).length);
    const rows = valueOf<Row[]>(await ask({ t: 'rows', id: id++, start: 0, end: 1 }));
    assert.equal(rows[0]?.string, expected);
    assert.equal(rows[0]?.chars, expected.length);
  }
  assert.equal(BUILDING_CANONICAL, codec.encode(BUILDING, { precision: 6, favor: 'size' }));
  // The tiler was never sent anything: there is none here, and no revision moved.
  assert.equal(
    replies.filter((r) => r.t === 'done' && r.ok && r.summary?.revision !== 1).length,
    0,
  );
});

test('Z and M have precisions of their own', async () => {
  const { ask } = host();
  const text = JSON.stringify(TRACK);
  const same = done(await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }));
  assert.equal(same.summary?.hasZ, true);
  assert.equal(same.texts.geotini?.text, codec.encode(TRACK, { precision: 6 }));
  const one = done(await ask({ t: 'options', id: 2, options: with_({ zPrecision: 1 }) }));
  assert.equal(one.texts.geotini?.text, codec.encode(TRACK, { precision: 6, zPrecision: 1 }));
  assert.ok((one.summary?.sizes?.chars ?? 0) < (same.summary?.sizes?.chars ?? 0));
  const inspection = valueOf<Inspection>(await ask({ t: 'inspect', id: 3, row: 0 }));
  assert.deepEqual(inspection.settings, {
    precision: 6,
    zPrecision: 1,
    mPrecision: null,
    check: 'none',
  });
  // The GeoJSON it is measured against has the numbers the string holds.
  assert.equal(
    one.summary?.sizes?.jsonChars,
    JSON.stringify(codec.decode(one.texts.geotini?.text ?? '')).length,
  );
  const withM: Geometry = { type: 'Point', coordinates: [1.5, 2.5, 3.25, 1700000000] };
  const m = done(
    await ask({
      t: 'convert',
      id: 4,
      format: 'geojson',
      text: JSON.stringify(withM),
      options: with_({ zPrecision: 2, mPrecision: 0 }),
    }),
  );
  assert.equal(m.summary?.hasM, true);
  assert.equal(
    m.texts.geotini?.text,
    codec.encode(withM, { precision: 6, zPrecision: 2, mPrecision: 0 }),
  );
});

test('a precision the geometry does not fit is the encoder’s refusal, said as it says it', async () => {
  const { ask } = host();
  const s = summaryOf(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(BUILDING),
      options: with_({ precision: 15 }),
    }),
  );
  let said = '';
  try {
    codec.encode(BUILDING, 15);
  } catch (e) {
    said = (e as Error).message;
  }
  assert.notEqual(said, '');
  assert.equal(s.sizes?.skipped, 1);
  assert.equal(s.sizes?.refused, said);
  assert.equal(s.sizes?.chars, 0);
  // One precision lower fits, and nothing is left over from the refusal.
  const fits = summaryOf(await ask({ t: 'options', id: 2, options: with_({ precision: 13 }) }));
  assert.equal(fits.sizes?.skipped, 0);
  assert.equal(fits.sizes?.refused, undefined);
});

test('the sizes: characters, bytes, GeoJSON, by type, and both through gzip', async () => {
  const { ask, replies } = host();
  const geometries: Geometry[] = [
    BUILDING,
    { type: 'Point', coordinates: [13.40495, 52.52001] },
    { type: 'Point', coordinates: [2.3522, 48.8566] },
    { type: 'LineString', coordinates: TRACK.coordinates.map((p) => p.slice(0, 2)) },
  ];
  const text = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      ...geometries.map((geometry) => ({ type: 'Feature', properties: { a: 1 }, geometry })),
      { type: 'Feature', properties: {}, geometry: null },
    ],
  });
  const s = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }),
  );
  const strings = geometries.map((g) => codec.encode(g, 6));
  const json = strings.map((x) => JSON.stringify(codec.decode(x)));
  const sum = (list: { length: number }[]): number => list.reduce((n, x) => n + x.length, 0);
  const sizes = s.sizes;
  assert.ok(sizes);
  assert.equal(sizes.chars, sum(strings));
  assert.equal(sizes.jsonChars, sum(json));
  assert.equal(sizes.bytes, sum(geometries.map((g) => codec.encodeValue(g, 6))));
  assert.equal(sizes.skipped, 1);
  assert.deepEqual(sizes.byType, {
    Point: { features: 2, chars: sum(strings.slice(1, 3)), jsonChars: sum(json.slice(1, 3)) },
    LineString: { features: 1, chars: strings[3]!.length, jsonChars: json[3]!.length },
    Polygon: { features: 1, chars: strings[0]!.length, jsonChars: json[0]!.length },
  });
  // The properties are in neither number: geotini holds geometry only.
  assert.ok(!json.join('').includes('"a"'));
  // Gzip can't answer at once, so it follows the answer.
  assert.equal(sizes.gzip, null);
  await until(() => replies.some((r) => r.t === 'gzip'));
  const gzip = replies.find((r) => r.t === 'gzip');
  assert.ok(gzip?.t === 'gzip');
  assert.equal(gzip.stamp, s.stamp);
  // One string per line, and one geometry per line, as gzip writes them.
  assert.equal(gzip.gzip.strings, gzipSync(strings.join('\n') + '\n').length);
  assert.equal(gzip.gzip.json, gzipSync(json.join('\n') + '\n').length);
});

test('a big document: options write it again with progress, and an older count stops', async () => {
  const { host: h, ask, replies } = host();
  const features = [];
  for (let i = 0; i < 40_000; i++) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [(i % 360) - 180 + 0.123456, (i % 170) - 85 + 0.5] },
    });
  }
  const text = JSON.stringify({ type: 'FeatureCollection', features });
  const s = summaryOf(
    await ask({ t: 'open', id: 1, blob: new Blob([text]), name: 'p.geojson', options: DEFAULTS }),
  );
  assert.equal(s.sizes, null);
  // Before the first count is over, the options change twice.
  const five = h.handle({ t: 'options', id: 2, options: with_({ precision: 5 }) });
  const three = h.handle({ t: 'options', id: 3, options: with_({ precision: 3, check: 'short' }) });
  await Promise.all([five, three]);
  await until(() => replies.some((r) => r.t === 'sizes'));
  const counted = replies.filter((r) => r.t === 'sizes');
  // Only the newest strings were counted to the end.
  assert.equal(counted.length, 1);
  const sizes = counted[0];
  assert.ok(sizes?.t === 'sizes');
  assert.equal(sizes.stamp, s.stamp + 2);
  let chars = 0;
  for (const f of features) {
    chars += codec.encode(f.geometry as Geometry, { precision: 3, checksum: 'short' }).length;
  }
  assert.equal(sizes.sizes.chars, chars);
  assert.deepEqual(Object.keys(sizes.sizes.byType), ['Point']);
  assert.equal(sizes.sizes.byType.Point?.features, 40_000);
  // The counts don't wait for gzip: its two sizes are a pass of their own,
  // and follow for the same strings.
  assert.equal(sizes.sizes.gzip, null);
  await until(() => replies.some((r) => r.t === 'gzip'));
  const zipped = replies.filter((r) => r.t === 'gzip');
  assert.equal(zipped.length, 1);
  assert.ok(zipped[0]?.t === 'gzip');
  assert.equal(zipped[0].stamp, sizes.stamp);
  const lines = features.map((f) =>
    codec.encode(f.geometry as Geometry, { precision: 3, checksum: 'short' }),
  );
  assert.equal(zipped[0].gzip.strings, gzipSync(lines.join('\n') + '\n').length);
  assert.equal(
    zipped[0].gzip.json,
    gzipSync(lines.map((s) => JSON.stringify(codec.decode(s))).join('\n') + '\n').length,
  );
  // Reports of how far it is came before it, for these strings.
  const progress = replies.filter((r) => r.t === 'sizing' && r.stamp === sizes.stamp);
  assert.ok(progress.length > 0);
  const answers = replies.filter((r): r is Done => r.t === 'done' && r.ok);
  assert.deepEqual(
    answers.map((r) => [r.id, r.summary?.revision, r.summary?.stamp, r.summary?.sizes]),
    [
      [1, 1, 1, null],
      [2, 1, 2, null],
      [3, 1, 3, null],
    ],
  );
  // A row is written at the options the moment it is asked for.
  const rows = valueOf<Row[]>(await ask({ t: 'rows', id: 4, start: 39_999, end: 40_000 }));
  assert.equal(
    rows[0]?.string,
    codec.encode(features[39_999]!.geometry as Geometry, { precision: 3, checksum: 'short' }),
  );
});

test('strings that were given stay as given, and say which are not canonical', async () => {
  const { ask } = host();
  const point = codec.encode({ type: 'Point', coordinates: [13.40495, 52.52001] }, 5);
  const text = `${point}\n${BUILDING_STRING}\n${BUILDING_CANONICAL}`;
  const reply = done(
    await ask({ t: 'convert', id: 1, format: 'geotini', text, options: DEFAULTS }),
  );
  const s = reply.summary;
  assert.ok(s);
  assert.equal(s.given, true);
  // The second string is the default encoder's, which chose otherwise.
  assert.equal(s.sizes?.nonCanonical, 1);
  assert.equal(s.sizes?.firstNonCanonical, 1);
  assert.notEqual(codec.canonical(BUILDING_STRING), BUILDING_STRING);

  const first = valueOf<Inspection>(await ask({ t: 'inspect', id: 2, row: 0 }));
  assert.equal(first.string, point);
  assert.equal(first.settings.precision, 5);
  assert.equal(first.canonical, undefined);
  // The options say 6 decimals, and the string has 5: at the options it is another string.
  assert.equal(first.atOptions, codec.encode(codec.decode(point), 6));
  const second = valueOf<Inspection>(await ask({ t: 'inspect', id: 3, row: 1 }));
  assert.equal(second.canonical, BUILDING_CANONICAL);
  assert.equal(second.canonical, codec.canonical(BUILDING_STRING));
  assert.equal(second.atOptions, undefined);
  const third = valueOf<Inspection>(await ask({ t: 'inspect', id: 4, row: 2 }));
  assert.equal(third.canonical, undefined);
  assert.equal(third.atOptions, BUILDING_STRING);

  // One press: every string is its canonical spelling, each at its own settings.
  const replaced = done(await ask({ t: 'canonical', id: 5 }));
  assert.equal(
    replaced.texts.geotini?.text,
    [point, BUILDING_CANONICAL, BUILDING_CANONICAL].join('\n'),
  );
  assert.equal(replaced.summary?.revision, s.revision);
  assert.equal(replaced.summary?.stamp, s.stamp + 1);
  assert.equal(
    valueOf<string>(await ask({ t: 'form', id: 6, row: 1, form: 'string' })),
    BUILDING_CANONICAL,
  );
});

test('given strings are written at other settings with canonical(str, { to })', async () => {
  const { ask } = host();
  const point = codec.encode({ type: 'Point', coordinates: [13.40495, 52.52001] }, 5);
  const text = `${point}\n${BUILDING_STRING}`;
  done(await ask({ t: 'convert', id: 1, format: 'geotini', text, options: DEFAULTS }));
  const to = { precision: 7, checksum: 'short' } as const;
  const options = with_({ precision: 7, check: 'short', encoder: 'size' });
  const inspection = valueOf<Inspection>(await ask({ t: 'inspect', id: 2, row: 1 }));
  assert.equal(inspection.atOptions, BUILDING_STRING === inspection.string ? undefined : '');
  const reply = done(await ask({ t: 'options', id: 3, options }));
  assert.equal(reply.summary?.given, false);
  assert.equal(
    reply.texts.geotini?.text,
    [codec.canonical(point, { to }), codec.canonical(BUILDING_STRING, { to })].join('\n'),
  );
  // Which is what the canonical encoder writes for the decoded geometry.
  assert.equal(
    codec.canonical(BUILDING_STRING, { to }),
    codec.encode(codec.decode(BUILDING_STRING), { ...to, favor: 'size' }),
  );
  assert.equal(reply.summary?.sizes?.nonCanonical, undefined);
  // With another encoder the strings are that encoder's.
  const fast = done(await ask({ t: 'options', id: 4, options: with_({ encoder: 'speed' }) }));
  assert.equal(
    fast.texts.geotini?.text,
    [
      codec.encode(codec.decode(point), { precision: 6, favor: 'speed' }),
      codec.encode(BUILDING, { precision: 6, favor: 'speed' }),
    ].join('\n'),
  );
});

test('what the decoder is told: a required check and the two limits', async () => {
  const { ask } = host();
  const checked = codec.encode(BUILDING, { precision: 6, checksum: 'short' });
  const required = with_({ requireCheck: true });
  summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geotini', text: checked, options: required }),
  );
  const none = failed(
    await ask({ t: 'convert', id: 2, format: 'geotini', text: BUILDING_STRING, options: required }),
  );
  assert.equal(none.problem.code, 'CHECKSUM');
  assert.equal(none.problem.message, 'A check is required, and this string has none.');
  assert.equal(none.problem.excerpt?.marked, 'U');
  assert.equal(none.problem.excerpt.label, 'a header without a check');

  // A Polygon of 6 positions holds 9: itself, its polygon, its ring and the 6.
  const nine = with_({ maxPositions: 9 });
  summaryOf(
    await ask({ t: 'convert', id: 3, format: 'geotini', text: BUILDING_STRING, options: nine }),
  );
  const eight = failed(
    await ask({
      t: 'convert',
      id: 4,
      format: 'geotini',
      text: BUILDING_STRING,
      options: with_({ maxPositions: 8 }),
    }),
  );
  assert.equal(eight.problem.code, 'LIMIT_EXCEEDED');
  assert.match(eight.problem.message, /more than the 8 positions/);
  assert.equal(eight.problem.excerpt, undefined);
  const short = failed(
    await ask({
      t: 'convert',
      id: 5,
      format: 'geotini',
      text: BUILDING_STRING,
      options: with_({ maxLength: 21 }),
    }),
  );
  assert.equal(short.problem.code, 'LIMIT_EXCEEDED');
  assert.match(short.problem.message, /22 characters.*take 21 at most/);
  // The limits are for strings from elsewhere. What the document holds is
  // written and measured without them.
  const s = summaryOf(
    await ask({
      t: 'convert',
      id: 6,
      format: 'geojson',
      text: JSON.stringify(BUILDING),
      options: with_({ maxPositions: 1, maxLength: 1, requireCheck: true }),
    }),
  );
  assert.equal(s.sizes?.chars, 22);
  assert.equal(s.sizes?.skipped, 0);
});

test('a refusal says where: the character, the string of a list, the check, the end', async () => {
  const { ask } = host();
  let id = 1;
  const convert = async (text: string, options = DEFAULTS): Promise<Failed['problem']> =>
    failed(await ask({ t: 'convert', id: id++, format: 'geotini', text, options })).problem;

  const bad = await convert('U6-Egwyp*YOSOLEubRTJXU');
  assert.equal(bad.code, 'BAD_CHARACTER');
  assert.deepEqual(
    [bad.excerpt?.before, bad.excerpt?.marked, bad.excerpt?.after],
    ['U6-Egwyp', '*', 'YOSOLEubRT'],
  );
  assert.equal(bad.excerpt?.position, 9);
  assert.equal(bad.excerpt.length, 22);
  assert.deepEqual(bad.excerpt.select, [8, 9]);
  assert.equal(bad.excerpt.cutBefore, false);
  assert.equal(bad.excerpt.cutAfter, true);

  // The third string of a list, after a quote: the place is in the text as it was typed.
  const text = `${BUILDING_STRING}\nDZqSC6hPP,\n  "U6-Egwyp*YOSOLEubRTJXU"`;
  const third = await convert(text);
  assert.equal(third.line, 3);
  assert.equal(third.excerpt?.marked, '*');
  assert.equal(text.slice(...(third.excerpt.select ?? [0, 0])), '*');

  const cut = await convert(BUILDING_STRING.slice(0, 16));
  assert.equal(cut.code, 'TRUNCATED');
  assert.equal(cut.excerpt?.marked, '');
  assert.equal(cut.excerpt.before, BUILDING_STRING.slice(0, 16));
  assert.equal(cut.excerpt.after, '');
  assert.deepEqual(cut.excerpt.select, [16, 16]);

  const extra = await convert(`${BUILDING_STRING}AAAA`);
  assert.equal(extra.code, 'TRAILING_DATA');
  assert.equal(extra.excerpt?.marked, 'AAAA');
  assert.equal(extra.excerpt.position, 23);
  assert.equal(extra.excerpt.label, 'the geometry ended before this');

  for (const [checksum, length] of [
    ['short', 2],
    [true, 6],
  ] as const) {
    const checked = codec.encode(BUILDING, { precision: 6, checksum });
    // One character of the body is another one.
    const damaged = `${checked.slice(0, 10)}${checked[10] === 'A' ? 'B' : 'A'}${checked.slice(11)}`;
    const p = await convert(damaged);
    assert.equal(p.code, 'CHECKSUM');
    assert.equal(p.excerpt?.marked, checked.slice(-length));
    assert.equal(p.excerpt.label, 'the check');
    assert.match(p.message, /can't say where/);
  }

  // A value in hex is refused as bytes, and no character of it is marked.
  const value = await convert('0xff00');
  assert.equal(value.excerpt, undefined);
});

test('a long string is cut around the place, and a long mark is cut too', async () => {
  const { ask } = host();
  const line: LineString = { type: 'LineString', coordinates: [] };
  for (let i = 0; i < 400; i++) line.coordinates.push([10 + i * 0.001, 50 + Math.sin(i) * 0.01]);
  const s = codec.encode(line, 6);
  assert.ok(s.length > 300);
  const text = `${s.slice(0, 200)}!${s.slice(200)}`;
  const p = failed(
    await ask({ t: 'convert', id: 1, format: 'geotini', text, options: DEFAULTS }),
  ).problem;
  assert.equal(p.excerpt?.marked, '!');
  assert.equal(p.excerpt.before.length, 28);
  assert.equal(p.excerpt.after.length, 10);
  assert.equal(p.excerpt.cutBefore, true);
  assert.equal(p.excerpt.cutAfter, true);
  assert.equal(p.excerpt.position, 201);
  const extra = failed(
    await ask({
      t: 'convert',
      id: 2,
      format: 'geotini',
      text: s + 'A'.repeat(90),
      options: DEFAULTS,
    }),
  ).problem;
  assert.equal(extra.code, 'TRAILING_DATA');
  assert.equal(extra.excerpt?.marked.length, 24);
  assert.equal(extra.excerpt.after, '');
  assert.equal(extra.excerpt.cutAfter, true);
  assert.deepEqual(extra.excerpt.select, [s.length, s.length + 90]);
});

test('the binary form: hex and base64 of the value, and both read back to the same string', async () => {
  const { ask } = host();
  done(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(BUILDING),
      options: DEFAULTS,
    }),
  );
  const shown = valueOf<Inspection>(await ask({ t: 'inspect', id: 2, row: 0 }));
  const value = codec.toValue(BUILDING_STRING);
  assert.equal(shown.string, BUILDING_STRING);
  assert.equal(shown.chars, 22);
  assert.equal(shown.bytes, 17);
  assert.equal(shown.bytes, value.length);
  assert.equal(shown.hex, Buffer.from(value).toString('hex'));
  assert.equal(shown.base64, Buffer.from(value).toString('base64'));
  assert.equal(shown.cut, false);
  assert.equal(shown.canonical, undefined);
  assert.equal(valueOf<string>(await ask({ t: 'form', id: 3, row: 0, form: 'hex' })), shown.hex);
  assert.equal(valueOf<Inspection | null>(await ask({ t: 'inspect', id: 4, row: 1 })), null);

  // Pasted back in either spelling, the value is read through fromValue
  // into the string it came from, and shows the same bytes again.
  for (const text of [shown.hex, `0x${shown.hex}`, shown.base64]) {
    const again = done(
      await ask({ t: 'convert', id: 5, format: 'geotini', text, options: DEFAULTS }),
    );
    assert.equal(again.summary?.given, true);
    assert.match(again.summary.format, /^binary value in (hex|base64)$/);
    const back = valueOf<Inspection>(await ask({ t: 'inspect', id: 6, row: 0 }));
    assert.equal(back.string, BUILDING_STRING);
    assert.equal(back.string, codec.fromValue(value));
    assert.equal(back.hex, shown.hex);
    assert.equal(back.base64, shown.base64);
    assert.equal(back.canonical, BUILDING_CANONICAL);
  }
  // A check is of the form it is in: the value's own, not the string's.
  const checked = codec.encode(BUILDING, { precision: 6, checksum: true });
  done(await ask({ t: 'convert', id: 7, format: 'geotini', text: checked, options: DEFAULTS }));
  const withCheck = valueOf<Inspection>(await ask({ t: 'inspect', id: 8, row: 0 }));
  assert.equal(withCheck.settings.check, 'full');
  assert.equal(
    withCheck.hex,
    Buffer.from(codec.encodeValue(BUILDING, { precision: 6, checksum: true })).toString('hex'),
  );
  assert.equal(codec.fromValue(Buffer.from(withCheck.hex, 'hex')), checked);
});

test('a long geometry: its row and its forms are cut for showing, and whole for copying', async () => {
  const { ask } = host();
  const line: LineString = { type: 'LineString', coordinates: [] };
  for (let i = 0; i < 3000; i++) line.coordinates.push([10 + i * 0.0013, 50 + Math.sin(i) * 0.02]);
  done(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: JSON.stringify(line),
      options: DEFAULTS,
    }),
  );
  const s = codec.encode(line, 6);
  assert.ok(s.length > ROW_STRING);
  const rows = valueOf<Row[]>(await ask({ t: 'rows', id: 2, start: 0, end: 1 }));
  assert.equal(rows[0]?.string, s.slice(0, ROW_STRING));
  assert.equal(rows[0]?.chars, s.length);
  const shown = valueOf<Inspection>(await ask({ t: 'inspect', id: 3, row: 0 }));
  assert.equal(shown.cut, true);
  assert.equal(shown.string, s.slice(0, FORM_TEXT));
  assert.equal(shown.hex.length, FORM_TEXT);
  assert.equal(shown.base64.length, FORM_TEXT);
  const value = Buffer.from(codec.toValue(s));
  assert.ok(value.toString('hex').startsWith(shown.hex));
  assert.ok(value.toString('base64').startsWith(shown.base64));
  assert.equal(valueOf<string>(await ask({ t: 'form', id: 4, row: 0, form: 'string' })), s);
  assert.equal(
    valueOf<string>(await ask({ t: 'form', id: 5, row: 0, form: 'hex' })),
    value.toString('hex'),
  );
  assert.equal(
    valueOf<string>(await ask({ t: 'form', id: 6, row: 0, form: 'base64' })),
    value.toString('base64'),
  );
  assert.equal(
    valueOf<string>(await ask({ t: 'form', id: 7, row: 0, form: 'canonical' })),
    codec.canonical(s),
  );
});

test('the bounds of a row, for the map to go to', async () => {
  const { ask } = host();
  const text = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: {}, geometry: BUILDING },
      { type: 'Feature', properties: {}, geometry: null },
      { type: 'Feature', properties: {}, geometry: TRACK },
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 2] } },
    ],
  });
  done(await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }));
  let id = 2;
  const bounds = async (row: number): Promise<unknown> =>
    valueOf(await ask({ t: 'bounds', id: id++, row }));
  assert.deepEqual(await bounds(0), [14.422621, 50.085635, 14.422729, 50.085719]);
  assert.equal(await bounds(1), null);
  // Z is not part of it.
  assert.deepEqual(await bounds(2), [7.65861, 45.97637, 7.65987, 45.97722]);
  assert.deepEqual(await bounds(3), [1, 2, 1, 2]);
  assert.equal(await bounds(4), null);
  assert.equal(await bounds(-1), null);
});

// The conformance vectors, through the panel's path.

interface EncodeCase {
  kind: 'geometry' | 'line';
  input: Geometry;
  options: LibraryOptions;
  string: string;
  binary: string;
}

for (const [file, step] of [
  ['encode', 4],
  ['encode-informative', 4],
] as const) {
  test(`vectors/${file}.json: GeoJSON in a box gives the vector's string and value`, async () => {
    const { ask } = host();
    const cases = sample(
      vectors<EncodeCase>(file).filter((c) => c.kind === 'geometry'),
      step,
    );
    assert.ok(cases.length > 150);
    let id = 1;
    for (const c of cases) {
      const options = panelOptions(c.options);
      const reply = done(
        await ask({
          t: 'convert',
          id: id++,
          format: 'geojson',
          text: JSON.stringify(c.input),
          options,
        }),
      );
      const why = JSON.stringify(c).slice(0, 300);
      assert.equal(reply.summary?.sizes?.skipped, 0, why);
      if (reply.texts.geotini?.complete) assert.equal(reply.texts.geotini.text, c.string, why);
      assert.equal(
        valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'string' })),
        c.string,
        why,
      );
      assert.equal(
        valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'hex' })),
        c.binary,
        why,
      );
    }
  });
}

interface DecodeCase {
  kind: 'geometry' | 'line';
  string: string;
  binary: string;
  precision: number;
  zPrecision?: number;
  mPrecision?: number;
  geometry: Geometry;
  canonical: true | string;
  canonicalBinary?: string;
  options?: LibraryOptions;
}

test('vectors/decode.json: a string in the box gives the vector’s geometry, canonical string and value', async () => {
  const { ask } = host();
  const cases = sample(
    vectors<DecodeCase>('decode').filter((c) => c.kind === 'geometry'),
    6,
  );
  assert.ok(cases.length > 500);
  let id = 1;
  let values = 0;
  for (const c of cases) {
    const why = `${c.string.slice(0, 80)} ${JSON.stringify(c.options ?? {})}`;
    const reply = done(
      await ask({
        t: 'convert',
        id: id++,
        format: 'geotini',
        text: c.string,
        options: panelDecoding(c.options),
      }),
    );
    const feature = valueOf<{ geometry: Geometry }>(await ask({ t: 'feature', id: id++, row: 0 }));
    const shown = valueOf<Inspection>(await ask({ t: 'inspect', id: id++, row: 0 }));
    const string = valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'string' }));
    assert.equal(shown.string, string.slice(0, FORM_TEXT));
    // A string of nothing but hex digits is read as a value when it is
    // one. That is the panel's rule, not the library's, and it is rare.
    if (string !== c.string) {
      assert.match(c.string, /^([0-9a-f]{2})+$|^([0-9A-F]{2})+$/, why);
      values++;
      continue;
    }
    // JSON has no -0, and the GeoJSON tab is JSON.
    assert.deepEqual(JSON.parse(JSON.stringify(feature.geometry)), c.geometry, why);
    assert.equal(reply.summary?.given, true, why);
    assert.deepEqual(
      shown.settings,
      {
        precision: c.precision,
        zPrecision: c.zPrecision ?? null,
        mPrecision: c.mPrecision ?? null,
        check: shown.settings.check,
      },
      why,
    );
    const canonical = c.canonical === true ? c.string : c.canonical;
    assert.equal(reply.summary.sizes?.nonCanonical, c.canonical === true ? 0 : 1, why);
    assert.equal(
      valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'canonical' })),
      canonical,
      why,
    );
    assert.equal(
      valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'hex' })),
      c.binary,
      why,
    );
    // The canonical replacement, pressed.
    const replaced = done(await ask({ t: 'canonical', id: id++ }));
    if (replaced.texts.geotini?.complete) assert.equal(replaced.texts.geotini.text, canonical, why);
    if (c.canonicalBinary !== undefined) {
      assert.equal(
        valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'hex' })),
        c.canonicalBinary,
        why,
      );
    }
  }
  assert.ok(values < cases.length / 100, `${values} strings were read as values`);
});

test('vectors/decode.json: a value pasted as hex or base64 is read back to the vector’s string', async () => {
  const { ask } = host();
  const cases = sample(
    vectors<DecodeCase>('decode').filter((c) => c.kind === 'geometry' && !c.options),
    9,
  );
  let id = 1;
  let ambiguous = 0;
  for (const c of cases) {
    const base64 = Buffer.from(c.binary, 'hex').toString('base64');
    for (const text of [`0x${c.binary}`, base64]) {
      // A value has the bits of its string, so when its bytes come out even
      // its base64 is that string, character for character.
      if (text === c.string) continue;
      const reply = done(
        await ask({ t: 'convert', id: id++, format: 'geotini', text, options: DEFAULTS }),
      );
      const string = valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'string' }));
      // Base64 of a value can be a valid string of its own. The string
      // decoder is asked first, so there it is that string's geometry.
      if (string !== c.string) {
        assert.equal(text, base64);
        assert.equal(string, text);
        ambiguous++;
        continue;
      }
      assert.match(reply.summary?.format ?? '', /^binary value in/);
      assert.equal(
        valueOf<string>(await ask({ t: 'form', id: id++, row: 0, form: 'hex' })),
        c.binary,
      );
    }
  }
  assert.ok(ambiguous < cases.length / 20, `${ambiguous} of ${cases.length}`);
});

interface InvalidCase {
  kind: 'geometry' | 'line';
  string: string;
  code: GeotiniErrorCode;
  options?: LibraryOptions;
}

test('vectors/invalid.json: a refused string shows the vector’s code, and a place that holds', async () => {
  const { ask } = host();
  const cases = sample(
    vectors<InvalidCase>('invalid').filter(
      (c) => c.kind === 'geometry' && c.string !== '' && !/\s/.test(c.string),
    ),
    1,
  );
  assert.ok(cases.length > 1000);
  const outcome = (s: string, o: object): string => {
    try {
      codec.decode(s, o);
      return '';
    } catch (e) {
      return (e as { code: string }).code;
    }
  };
  let id = 1;
  let read = 0;
  let placed = 0;
  let stopped = 0;
  const codes = new Set<string>();
  for (const c of cases) {
    const why = `${JSON.stringify(c.string.slice(0, 80))} ${c.code} ${JSON.stringify(c.options ?? {})}`;
    const options = panelDecoding(c.options);
    const decode = decodeOptions(options);
    const reply = await ask({ t: 'convert', id: id++, format: 'geotini', text: c.string, options });
    assert.equal(reply.t, 'done');
    if ((reply as Done).ok) {
      // The same rule as above: these few are valid binary values in hex or base64.
      read++;
      continue;
    }
    const problem = (reply as Failed).problem;
    // A quote at either end is taken off before the string is read, and
    // one separator makes two strings: not what the vector is about.
    if (/^["']|["']$|[,;]/.test(c.string)) continue;
    // And +, / and = are characters of base64, so a text with one is read
    // as a binary value and refused as one.
    if (/^[A-Za-z0-9+/_-]+=*$/.test(c.string) && /[+/=]/.test(c.string)) continue;
    assert.equal(problem.code, c.code, why);
    const e = problem.excerpt;
    if (!e) continue;
    placed++;
    codes.add(c.code);
    const [start, end] = e.select ?? [-1, -1];
    assert.ok(start >= 0 && end >= start && end <= c.string.length, why);
    assert.equal(c.string.slice(start, start + e.marked.length), e.marked, why);
    assert.equal(e.position, start + 1, why);
    assert.equal(e.length, c.string.length, why);
    if (e.label === 'the geometry ended before this') {
      // What is before the mark is a whole string.
      assert.equal(outcome(c.string.slice(0, start), decode), '', why);
    }
    if (e.label !== 'refused by here') continue;
    stopped++;
    // Cut off after the marked character the refusal is the same, and cut
    // off anywhere before it the string only ends early.
    assert.equal(end, start + 1, why);
    assert.equal(outcome(c.string.slice(0, end), decode), c.code, why);
    for (let cut = 1; cut < end; cut++) {
      assert.equal(outcome(c.string.slice(0, cut), decode), 'TRUNCATED', why);
    }
    for (let cut = end; cut <= c.string.length; cut++) {
      assert.equal(outcome(c.string.slice(0, cut), decode), c.code, why);
    }
  }
  assert.ok(read < cases.length / 50, `${read} refused strings were read as values`);
  // Most refusals get a place, and the search by shorter copies finds one
  // for every kind of refusal in the body of a string.
  assert.ok(placed > cases.length * 0.6, `${placed} of ${cases.length} placed`);
  assert.ok(stopped > 150, `${stopped} found by shorter copies`);
  for (const code of [
    'TRUNCATED',
    'BAD_CHARACTER',
    'TRAILING_DATA',
    'CHECKSUM',
    'NON_CANONICAL',
    'OUT_OF_RANGE',
    'UNSUPPORTED_VERSION',
    'BAD_HEADER',
    'EMPTY_CLOSED_PATH',
    'COUNT_TOO_LARGE',
  ]) {
    assert.ok(codes.has(code), `no place for any ${code}`);
  }
});

test('one damaged character: the place is at the damage or after it, never before', () => {
  const strings = sample(
    vectors<DecodeCase>('decode').filter(
      (c) => c.kind === 'geometry' && !c.options && c.string.length >= 12 && c.string.length < 400,
    ),
    40,
  ).map((c) => c.string);
  assert.ok(strings.length > 50);
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let refused = 0;
  let placed = 0;
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  for (const s of strings) {
    // In a string with a check, every damage is CHECKSUM, and the check can't say where.
    if (settingsOf(s).check !== 'none') continue;
    for (let trial = 0; trial < 12; trial++) {
      const at = next(s.length);
      const other = ALPHABET[(ALPHABET.indexOf(s[at]!) + 1 + next(63)) % 64]!;
      const damaged = s.slice(0, at) + other + s.slice(at + 1);
      let code: GeotiniErrorCode | undefined;
      try {
        codec.decode(damaged);
      } catch (e) {
        code = (e as { code: GeotiniErrorCode }).code;
      }
      // Most damaged strings still decode, to another geometry. Of the
      // rest, the ones refused in their body are what this is about.
      if (!code || code === 'TRUNCATED' || code === 'TRAILING_DATA') continue;
      refused++;
      const mark = locate(codec, damaged, code);
      // No place: the decoder read all of the string before it refused it.
      if (!mark || mark.start < 0) continue;
      placed++;
      assert.ok(mark.start >= at, `${damaged} damaged at ${at}, marked at ${mark.start}`);
      // Damage to the first characters can make a header that says a check
      // follows. Then the place is the check, the last characters.
      if (code !== 'CHECKSUM') assert.equal(mark.end, mark.start + 1);
    }
  }
  assert.ok(refused > 30, `${refused} refused`);
  assert.ok(placed >= refused * 0.5, `${placed} of ${refused} placed`);
});
