// Links: a document's strings in the fragment of a URL, and back.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Geometry } from 'geotini';
import {
  LINK_LIMIT,
  QR_BYTES,
  SEPARATOR,
  SHORT_LINK,
  baseOf,
  fragmentOf,
  linkLength,
  parseLink,
} from '../../src/share/link.ts';
import { DEFAULTS } from '../../src/data/options.ts';
import type { Reply, Request } from '../../src/data/types.ts';
import { codec, host } from './helpers.ts';

// One of each geometry type, with Z, M and the empty ones among them.
const GEOMETRIES: Geometry[] = [
  { type: 'Point', coordinates: [13.40495, 52.52001] },
  { type: 'Point', coordinates: [] },
  { type: 'Point', coordinates: [7.65861, 45.97637, 4478.2] },
  { type: 'MultiPoint', coordinates: [[1, 2], [-3.5, 4.25]] }, // prettier-ignore
  { type: 'LineString', coordinates: [[7.65861, 45.97637], [7.66379, 45.98064], [7.67, 45.99]] }, // prettier-ignore
  { type: 'LineString', coordinates: [[0, 0, 10, 1700000000], [1, 1, 20, 1700000060]] }, // prettier-ignore
  { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 5]]] }, // prettier-ignore
  { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] }, // prettier-ignore
  { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6], [5, 5]]]] }, // prettier-ignore
  { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }, { type: 'GeometryCollection', geometries: [] }] }, // prettier-ignore
];

test('a dot is not in the alphabet, so it can stand between strings', () => {
  assert.equal(SEPARATOR, '.');
  for (const g of GEOMETRIES) {
    for (const options of [
      5,
      { precision: 7, checksum: true },
      { precision: 9, checksum: 'short' },
    ] as const) {
      // prettier-ignore
      // M as a time in seconds is too large for 7 and 9 decimals.
      const o = typeof options === 'number' ? options : { ...options, mPrecision: 0 };
      assert.ok(!codec.encode(g, o).includes(SEPARATOR));
    }
  }
});

test('every geometry type goes into a link and comes back the same', () => {
  for (const g of GEOMETRIES) {
    for (const o of [
      { precision: 5 },
      { precision: 6, mPrecision: 0, checksum: 'short' as const },
      { precision: 7, mPrecision: 0, favor: 'size' as const, checksum: true },
    ]) {
      // prettier-ignore
      const s = codec.encode(g, o);
      const fragment = fragmentOf([s]);
      assert.equal(fragment, `g=${s}`);
      // A fragment is taken as it is: nothing in it needs escaping.
      assert.equal(encodeURIComponent(s), s);
      assert.equal(new URL(`https://example.org/geotini/#${fragment}`).hash, `#${fragment}`);
      const link = parseLink(`#${fragment}`);
      assert.deepEqual(link, { strings: [s], embed: false, theme: null });
      assert.deepEqual(codec.decode(link?.strings[0] ?? ''), codec.decode(s));
    }
  }
});

test('several strings are one link, in their order', () => {
  const strings = GEOMETRIES.map((g) => codec.encode(g, { precision: 6, mPrecision: 0 }));
  const fragment = fragmentOf(strings);
  assert.equal(fragment, `g=${strings.join('.')}`);
  const link = parseLink(fragment);
  assert.deepEqual(link?.strings, strings);
  assert.deepEqual(
    link?.strings.map((s) => codec.decode(s)),
    strings.map((s) => codec.decode(s)),
  );
  // With the page's address it is as long as the lengths say.
  const base = baseOf({ origin: 'https://duoquote.github.io', pathname: '/geotini/' });
  assert.equal(base, 'https://duoquote.github.io/geotini/');
  const chars = strings.reduce((sum, s) => sum + s.length, 0);
  assert.equal(`${base}#${fragment}`.length, linkLength(base.length, chars, strings.length));
  assert.equal(linkLength(base.length, 0, 0), base.length);
});

test('the view is in the link after the strings, and a link can be only that', () => {
  assert.equal(fragmentOf(['DZqSC6hPP'], { embed: true }), 'g=DZqSC6hPP&embed=1');
  assert.equal(
    fragmentOf(['DZqSC6hPP'], { embed: true, theme: 'dark' }),
    'g=DZqSC6hPP&embed=1&theme=dark',
  );
  assert.equal(fragmentOf(['DZqSC6hPP'], { theme: null }), 'g=DZqSC6hPP');
  assert.equal(fragmentOf([]), '');
  assert.deepEqual(parseLink('#g=DZqSC6hPP&embed=1&theme=dark'), {
    strings: ['DZqSC6hPP'],
    embed: true,
    theme: 'dark',
  });
  // In any order, and without strings.
  assert.deepEqual(parseLink('theme=light&g=DZqSC6hPP'), {
    strings: ['DZqSC6hPP'],
    embed: false,
    theme: 'light',
  });
  assert.deepEqual(parseLink('#embed=1'), { strings: [], embed: true, theme: null });
  assert.deepEqual(parseLink('#embed=0&g=A'), { strings: ['A'], embed: false, theme: null });
  // A theme that isn't one is no theme.
  assert.deepEqual(parseLink('#g=A&theme=blue'), { strings: ['A'], embed: false, theme: null });
});

test("a fragment that isn't a link is left alone", () => {
  for (const fragment of ['', '#', '#top', '#section-2', '#map=3/1/2', '#G=DZqSC6hPP']) {
    assert.equal(parseLink(fragment), null, fragment);
  }
  // An empty g names nothing, and is still a link.
  assert.deepEqual(parseLink('#g='), { strings: [], embed: false, theme: null });
});

test('a dot a sentence left on a link, or two in a row, is passed over', () => {
  assert.deepEqual(parseLink('#g=DZqSC6hPP.')?.strings, ['DZqSC6hPP']);
  assert.deepEqual(parseLink('#g=DZqSC6hPP..U6-EgwypdYOSOLEubRTJXU')?.strings, [
    'DZqSC6hPP',
    'U6-EgwypdYOSOLEubRTJXU',
  ]);
});

test('a link with a character no string has says which one and where', () => {
  const one = parseLink('#g=DZqSC6h%20PP');
  assert.deepEqual(one?.strings, []);
  assert.equal(
    one?.error,
    'Character 8 of the string in the link is "%", and a geotini string has only A-Z, a-z, 0-9, - and _. The link was probably cut or changed on its way here.',
  );
  const many = parseLink('#g=DZqSC6hPP.U6-Egwyp+YOSOLEubRTJXU.A');
  assert.match(many?.error ?? '', /^Character 9 of the 2nd string in the link is "\+"/);
  assert.deepEqual(many?.strings, []);
  assert.match(parseLink('#g=A.B.C,D')?.error ?? '', /^Character 2 of the 3rd string in the link is ","/); // prettier-ignore
  assert.match(parseLink(`#g=${'A.'.repeat(10)}é`)?.error ?? '', /of the 11th string/);
  assert.match(parseLink(`#g=${'A.'.repeat(11)}é`)?.error ?? '', /of the 12th string/);
  assert.match(parseLink(`#g=${'A.'.repeat(20)}é`)?.error ?? '', /of the 21st string/);
  // The view is still read.
  assert.equal(parseLink('#g=a b&embed=1')?.embed, true);
});

test('the three lengths', () => {
  // DESIGN.md, "Links", says where each comes from.
  assert.equal(SHORT_LINK, 2000);
  assert.equal(QR_BYTES, 2953);
  assert.equal(LINK_LIMIT, 32_000);
});

// A link opened and a link written, through the data worker's own code:
// what the page does with `convert` and `text`.

async function ask(h: ReturnType<typeof host>, m: Request): Promise<Reply> {
  return h.ask(m);
}

test('a link is opened like pasted strings, and written back as the same link', async () => {
  const strings = GEOMETRIES.map((g) => codec.encode(g, { precision: 6, mPrecision: 0 }));
  const link = parseLink(`#${fragmentOf(strings)}`);
  assert.ok(link);
  const h = host();
  const done = await ask(h, {
    t: 'convert',
    id: 1,
    format: 'geotini',
    text: link.strings.join('\n'),
    options: DEFAULTS,
  });
  assert.ok(done.t === 'done' && done.ok);
  assert.equal(done.summary?.features, GEOMETRIES.length);
  // The strings are kept as they were given, so the link of the document
  // is the link it was opened from.
  assert.equal(done.summary?.given, true);
  const text = await ask(h, { t: 'text', id: 2, format: 'geotini', start: 0, end: 1e9 });
  assert.ok(text.t === 'value');
  const back = (text.value as string).split('\n').filter((s) => s !== '');
  assert.equal(fragmentOf(back), fragmentOf(strings));
  // It is a step of undo like any other text.
  assert.deepEqual(done.history, [1, 0]);
});

test('a link with a damaged string is refused with its code and its line, and nothing changes', async () => {
  const good = codec.encode(GEOMETRIES[7]!, 6);
  const h = host();
  await ask(h, { t: 'convert', id: 1, format: 'geotini', text: good, options: DEFAULTS });
  const link = parseLink(`#g=${good}.${good.slice(0, 10)}`);
  assert.ok(link && link.error === undefined);
  const done = await ask(h, {
    t: 'convert',
    id: 2,
    format: 'geotini',
    text: link.strings.join('\n'),
    options: DEFAULTS,
  });
  assert.ok(done.t === 'done' && !done.ok);
  assert.equal(done.problem.code, 'TRUNCATED');
  assert.equal(done.problem.line, 2);
  // The document that was there is still there.
  assert.equal(h.host.model.count, 1);
});
