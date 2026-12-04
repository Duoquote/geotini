// Seeds fuzz/corpus/decode with every string in ../../vectors,
// fuzz/corpus/bytes with every binary value there, and fuzz/corpus/wkb
// with every geometry of decode.json as WKB: little-endian ISO, and
// big-endian EWKB with an SRID.
//   node fuzz/seed.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const vectors = (name) =>
  JSON.parse(readFileSync(new URL(`../../../vectors/${name}`, import.meta.url), 'utf8')).cases;

function save(dir, bytes) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL(createHash('sha1').update(bytes).digest('hex'), dir), bytes);
}

const decodeDir = new URL('./corpus/decode/', import.meta.url);
let n = 0;
for (const name of ['encode.json', 'decode.json', 'invalid.json']) {
  for (const c of vectors(name)) {
    save(decodeDir, Buffer.from(c.string, 'utf8'));
    n++;
  }
}

const bytesDir = new URL('./corpus/bytes/', import.meta.url);
let b = 0;
for (const name of ['encode.json', 'decode.json', 'invalid.json', 'binary-decode.json', 'binary-invalid.json']) {
  for (const c of vectors(name)) {
    for (const v of [c.binary, c.canonicalBinary]) {
      if (typeof v !== 'string' || v === '') continue;
      save(bytesDir, Buffer.from(v, 'hex'));
      b++;
    }
  }
}

const TYPES = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'];

function dimOf(g) {
  if (g.type === 'GeometryCollection') return g.geometries.map(dimOf).find((d) => d) || 0;
  let c = g.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c.find((x) => x.length) || [];
  return c.length;
}

function wkb(g, d, ewkb, top, out) {
  const le = !ewkb;
  const u32 = (v) => {
    const b = Buffer.alloc(4);
    le ? b.writeUInt32LE(v >>> 0) : b.writeUInt32BE(v >>> 0);
    out.push(b);
  };
  const vals = (p) => {
    const b = Buffer.alloc(8 * p.length);
    p.forEach((x, i) => (le ? b.writeDoubleLE(x, 8 * i) : b.writeDoubleBE(x, 8 * i)));
    out.push(b);
  };
  const head = (t, top) => {
    out.push(Buffer.from([le ? 1 : 0]));
    if (!ewkb) return u32(t + [0, 0, 0, 1000, 3000][d]);
    const flags = [0, 0, 0, 0x80000000, 0xc0000000][d];
    if (top) {
      u32((t | flags | 0x20000000) >>> 0);
      u32(4326);
    } else u32((t | flags) >>> 0);
  };
  const seq = (c) => {
    u32(c.length);
    c.forEach(vals);
  };
  const t = TYPES.indexOf(g.type) + 1;
  head(t, top);
  const c = g.coordinates;
  if (t === 1) vals(c.length ? c : new Array(d).fill(NaN));
  else if (t === 2) seq(c);
  else if (t === 3) {
    u32(c.length);
    c.forEach(seq);
  } else if (t === 7) {
    u32(g.geometries.length);
    g.geometries.forEach((m) => wkb(m, d, ewkb, false, out));
  } else {
    u32(c.length);
    for (const part of c) wkb({ type: TYPES[t - 4], coordinates: part }, d, ewkb, false, out);
  }
}

const wkbDir = new URL('./corpus/wkb/', import.meta.url);
let m = 0;
for (const c of vectors('decode.json')) {
  if (!c.geometry) continue;
  const d = dimOf(c.geometry) || 2;
  for (const ewkb of [false, true]) {
    const out = [];
    wkb(c.geometry, d, ewkb, true, out);
    save(wkbDir, Buffer.concat(out));
    m++;
  }
}
console.log(`${n} decode seeds, ${b} bytes seeds, ${m} wkb seeds`);
