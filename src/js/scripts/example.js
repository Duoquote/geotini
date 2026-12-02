// Prints the worked examples and conformance strings of SPEC.md sections 20
// and 21, and checks each one decodes back. The strings are the canonical
// encoder's (SPEC.md section 16.4) and the bits come from the reference
// encoder's trace. Where the default encoder writes another string for the
// same geometry, this prints it too. test/spec.test.js checks SPEC.md's bit
// tables against the code.
//   node scripts/example.js
import { encode, decode } from '../src/reference.js';
import { encode as encodeDefault } from '../src/geotini.js';
import assert from 'node:assert/strict';

function show(title, geom, opts) {
  const rows = [];
  const str = encode(geom, opts, (label, bits) => rows.push([bits, label]));
  const back = decode(str);
  assert.deepEqual(back, geom, 'round-trip mismatch for ' + title);
  const allBits = rows.map((r) => r[0]).join('');
  console.log(`\n### ${title}`);
  console.log(`String (${str.length} chars, ${allBits.length} bits): \`${str}\``);
  if (opts?.mode == null) {
    const s = encodeDefault(geom, opts);
    console.log(s === str ? 'The default encoder writes the same string.' : `The default encoder writes \`${s}\`: valid, the same geometry, not canonical.`);
  }
  console.log('');
  for (const [b, l] of rows) console.log('    ' + b.padEnd(28) + l);
}

// 1. Point
show('A Point', { type: 'Point', coordinates: [13.40495, 52.52001] }, 5);

// 2. LineString (Google's classic example)
show('A LineString', { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] }, 5);

// 3. Polygon with a hole (forced mode 0 for clarity, AND natural ortho mode!)
const polyHole = {
  type: 'Polygon',
  coordinates: [
    [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]],
    [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]],
  ],
};
show('A Polygon with a hole (mode 0, delta)', polyHole, { precision: 5, mode: 0 });
show('A Polygon with a hole (mode 3, ortho)', polyHole, 5);

// 4. MultiPolygon (two rectangles, natural ortho mode!)
const multiPoly = {
  type: 'MultiPolygon',
  coordinates: [
    [[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]],
    [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]],
  ],
};
show('A MultiPolygon', multiPoly, 5);

// 5. Building in mode 3 (ortho)
const building = {
  type: 'Polygon',
  coordinates: [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]],
};
show('A Building in mode 3 (ortho)', building, 5);

// 6. The conformance strings of section 21, from the canonical encoder
console.log('\n### Test vectors');
const vectors = [
  ['empty Point', { type: 'Point', coordinates: [] }, 5],
  ['Point [0, 0]', { type: 'Point', coordinates: [0, 0] }, 5],
  ['Point [-180, -90]', { type: 'Point', coordinates: [-180, -90] }, 5],
  ['Point [180, 90] p7', { type: 'Point', coordinates: [180, 90] }, 7],
  ['Point [13.404954, 52.520008] p6', { type: 'Point', coordinates: [13.404954, 52.520008] }, 6],
  ['Point [13.4, 52.5] p2', { type: 'Point', coordinates: [13.4, 52.5] }, 2],
  ['Point [500, 500] wide', { type: 'Point', coordinates: [500, 500] }, 5],
  ['Point 3D p6 z1', { type: 'Point', coordinates: [13.404954, 52.520008, 34.5] }, { precision: 6, zPrecision: 1 }],
  ['Point p6, full check', { type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: true }],
  ['Point p6, short check', { type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: 'short' }],
  ['empty LineString', { type: 'LineString', coordinates: [] }, 5],
  ['1-pt LineString', { type: 'LineString', coordinates: [[1, 2]] }, 5],
  ['closed 2-pt LineString', { type: 'LineString', coordinates: [[1, 2], [1, 2]] }, 5],
  ['2-pt LineString', { type: 'LineString', coordinates: [[0, 0], [0.00001, 0.00001]] }, 5],
  ['LineString in projected metres p2, wide', { type: 'LineString', coordinates: [[500000.25, 5340000.5], [500012.75, 5340007], [500025.25, 5340013.5], [500037.75, 5340020]] }, 2],
  ['empty Polygon', { type: 'Polygon', coordinates: [] }, 5],
  ['open ring Polygon', { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }, 5],
  ['MultiLineString', { type: 'MultiLineString', coordinates: [[[0, 0]], [[0.00001, -0.00002]]] }, 5],
  ['empty GeometryCollection', { type: 'GeometryCollection', geometries: [] }, 5],
  ['GeometryCollection', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, 5],
];
for (const [label, g, opts] of vectors) {
  const s = encode(g, opts);
  assert.deepEqual(decode(s), g, label);
  assert.equal(encodeDefault(g, typeof opts === 'number' ? { precision: opts, favor: 'size' } : { ...opts, favor: 'size' }), s, label);
  console.log(`| \`${s}\` | ${label} |`);
}
