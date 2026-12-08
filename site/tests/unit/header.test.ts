// The header of a .geotini file, by the rules of integrations/gdal/README.md.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Point } from 'geotini';
import { parseHeader } from '../../src/data/header.ts';
import { Refused } from '../../src/data/list.ts';
import { codec, readText } from './helpers.ts';

const POINT: Point = { type: 'Point', coordinates: [13.40495, 52.52001] };
const POINT_STRING = 'DZqSC6hPP';

const failure = (read: Promise<unknown>): Promise<unknown> =>
  read.then(
    () => null,
    (e: unknown) => e,
  );

test('what a header says, and what is no header', () => {
  assert.deepEqual(parseHeader('#geotini\nDZqSC6hPP'), {});
  assert.deepEqual(parseHeader('#geotini  crs=OGC:CRS84   checksum=required\r\nDZqSC6hPP'), {
    crs: 'OGC:CRS84',
    checksum: 'required',
  });
  assert.deepEqual(parseHeader(`${String.fromCharCode(0xfeff)}#geotini checksum=optional`), {
    checksum: 'optional',
  });
  // A comment, a header that isn't the first line, and no header at all.
  assert.equal(parseHeader('#geotinix crs=EPSG:3857\nDZqSC6hPP'), null);
  assert.equal(parseHeader('DZqSC6hPP\n#geotini crs=EPSG:3857'), null);
  assert.equal(parseHeader('# a comment\n#geotini crs=EPSG:3857'), null);
  assert.equal(parseHeader(''), null);
});

test('a header this reader does not know is refused, so nothing is read wrong', async () => {
  // The five headers the GDAL driver's test refuses, but for the CRS it
  // can't look up: the playground has no table of them.
  for (const [header, said] of [
    ['#geotini order=latlng', /the key "order", which this reader doesn't know/],
    ['#geotini crs', /"crs" in it is not a key and a value/],
    ['#geotini crs=', /"crs=" in it is not a key and a value/],
    ['#geotini checksum=maybe', /checksum=maybe\. A checksum is "required" or "optional"/],
    ['#geotini crs=A crs=B', /gives crs twice/],
  ] as const) {
    assert.throws(() => parseHeader(header), said, header);
    await assert.rejects(readText(`${header}\n${POINT_STRING}`, 'x.geotini'), said, header);
  }
});

test('a header that names WGS84 says nothing, and any other system gets a note', async () => {
  for (const crs of [
    'EPSG:4326',
    'OGC:CRS84',
    'CRS84',
    'epsg:4326',
    'urn:ogc:def:crs:OGC:1.3:CRS84',
  ]) {
    const read = await readText(`#geotini crs=${crs}\n${POINT_STRING}\n`, 'p.geotini');
    assert.deepEqual(read.notes, [], crs);
    assert.deepEqual(read.geojson, POINT);
  }
  const mercator = await readText(`#geotini crs=EPSG:3857\n${POINT_STRING}\n`, 'p.geotini');
  assert.equal(mercator.notes.length, 1);
  assert.match(mercator.notes[0]!, /header says its coordinates are in EPSG:3857/);
  assert.match(mercator.notes[0]!, /expects WGS84 longitude and latitude and doesn't reproject/);
  // The numbers are kept as they are.
  assert.deepEqual(mercator.geojson, POINT);
  // Without a crs in the header there is nothing to say.
  assert.deepEqual((await readText(`#geotini\n${POINT_STRING}`, 'p.geotini')).notes, []);
});

test('checksum=required in the header refuses a string without a check', async () => {
  const checked = codec.encode(POINT, { precision: 5, checksum: true });
  const ok = await readText(`#geotini checksum=required\n${checked}\n`, 'c.geotini');
  assert.deepEqual(ok.geojson, POINT);
  const second = await failure(
    readText(
      `#geotini crs=EPSG:4326 checksum=required\n${checked}\n${POINT_STRING}\n`,
      'c.geotini',
    ),
  );
  assert.ok(second instanceof Refused);
  assert.equal(second.problem.code, 'CHECKSUM');
  assert.equal(second.problem.line, 2);
  // Refused as what it is, a string without its check, also as the first
  // one: with a header the file is a list of strings for sure.
  const first = await failure(
    readText(`#geotini checksum=required\n${POINT_STRING}\n`, 'c.geotini'),
  );
  assert.ok(first instanceof Refused);
  assert.equal(first.problem.code, 'CHECKSUM');
  // "optional" asks for nothing, and neither does a header without the key.
  const optional = await readText(`#geotini checksum=optional\n${POINT_STRING}`, 'c.geotini');
  assert.equal(optional.model.count, 1);
});
