import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Point } from 'geotini';
import { Refused, looksLikeList, readListText } from '../../src/data/list.ts';
import { Builder } from '../../src/data/model.ts';
import { codec, readText } from './helpers.ts';

const POINT: Point = { type: 'Point', coordinates: [13.40495, 52.52001] };
const BUILDING = 'U6-EgwypdYOSOLEubRTJXU';
const POINT_STRING = 'DZqSC6hPP';

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

test('strings separated by lines, commas or spaces, with quotes or without', async () => {
  for (const text of [
    `${BUILDING}\n${POINT_STRING}`,
    `${BUILDING}, ${POINT_STRING}`,
    `  ${BUILDING}\t${POINT_STRING}\r\n`,
    `"${BUILDING}",\n"${POINT_STRING}"`,
    `'${BUILDING}';'${POINT_STRING}'`,
  ]) {
    const read = await readText(text);
    assert.equal(read.format, 'geotini strings');
    assert.equal(read.root, 'geometries');
    assert.equal(read.model.count, 2);
    assert.deepEqual(read.geojson.features[1]?.geometry, POINT);
    // Each feature keeps the string it was read from.
    assert.equal(read.model.strings?.get(0), BUILDING);
    assert.equal(read.model.strings?.get(1), POINT_STRING);
  }
});

test('one string is one geometry', async () => {
  const read = await readText(POINT_STRING);
  assert.equal(read.format, 'geotini string');
  assert.equal(read.root, 'geometry');
  assert.deepEqual(read.geojson, POINT);
});

test('binary values as hex, with or without a prefix, in either case', async () => {
  const value = hex(codec.encodeValue(POINT));
  assert.equal(value, '0d9a920ba84f3c');
  for (const text of [
    value,
    value.toUpperCase(),
    `0x${value}`,
    `\\x${value}`,
    `0X${value.toUpperCase()}`,
  ]) {
    const read = await readText(text);
    assert.equal(read.format, 'binary value in hex', text);
    assert.deepEqual(read.geojson, POINT);
    // The feature's string is the string of the value.
    assert.equal(read.model.strings?.get(0), POINT_STRING);
  }
});

test('binary values as base64, standard or URL-safe, padded or not', async () => {
  const polygon = codec.decode(BUILDING);
  const bytes = codec.encodeValue(polygon, 6);
  const standard = base64(bytes);
  const urlSafe = standard.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  for (const text of [standard, urlSafe]) {
    const read = await readText(text);
    assert.deepEqual(read.geojson, polygon, text);
    assert.equal(read.model.strings?.get(0), codec.fromValue(bytes));
  }
  // With + or / or = it can't be a string, and is said to be a value.
  const checked = base64(codec.encodeValue(POINT, { checksum: true }));
  if (/[+/=]/.test(checked)) {
    assert.equal((await readText(checked)).format, 'binary value in base64');
  }
});

test('a list may mix strings and values', async () => {
  const read = await readText(`${BUILDING}\n0x${hex(codec.encodeValue(POINT))}`);
  assert.equal(read.format, 'geotini strings and binary values');
  assert.equal(read.model.count, 2);
});

test('a refused string says its code, what it means and which one it was', async () => {
  // The way text from the box is read. A file whose first string is
  // refused gets "can't tell what this is" instead: see formats.test.ts.
  const refused = (text: string): Promise<Refused> => {
    try {
      readListText(text, { builder: new Builder(), codec });
    } catch (e) {
      if (e instanceof Refused) return Promise.resolve(e);
      throw e;
    }
    throw new Error(`"${text}" was not refused`);
  };
  const cut = await refused(BUILDING.slice(0, 10));
  assert.equal(cut.problem.code, 'TRUNCATED');
  assert.equal(cut.problem.line, undefined);
  assert.match(cut.problem.message, /ends before its geometry does/);

  const second = await refused(`${BUILDING}\n${POINT_STRING.slice(0, 8)}\n${POINT_STRING}`);
  assert.equal(second.problem.line, 2);

  const prefixed = await refused('0xzz');
  assert.match(prefixed.problem.message, /even number of hex digits/);
  const damaged = await refused(`0x${hex(codec.encodeValue(POINT)).slice(0, 8)}`);
  assert.equal(damaged.problem.code, 'TRUNCATED');
});

test('what looks like a list, and what does not', () => {
  assert.ok(looksLikeList(`${BUILDING}\n${POINT_STRING}`));
  assert.ok(looksLikeList('0x0d9a920ba84f3c'));
  assert.ok(looksLikeList('DZqSC6hPPA=='));
  assert.ok(!looksLikeList('POINT (1 2)'));
  assert.ok(!looksLikeList('{"type":"Point"}'));
  assert.ok(!looksLikeList('name;with spaces and (brackets)'));
  assert.ok(!looksLikeList('   '));
});

test('a file of many strings', async () => {
  const strings: string[] = [];
  for (let i = 0; i < 5000; i++) {
    strings.push(codec.encode({ type: 'Point', coordinates: [i / 100, -i / 200] }, 6));
  }
  const read = await readText(strings.join('\n'), 'points.txt');
  assert.equal(read.model.count, 5000);
  assert.deepEqual(read.geojson.features[4999]?.geometry, {
    type: 'Point',
    coordinates: [49.99, -24.995],
  });
  assert.equal(read.model.strings?.get(4999), strings[4999]);
});
