// Makes GeoJSON files to load: points, lines and polygons with holes spread
// over Europe, each with a few properties. The same seed gives the same
// file. The benchmarks and the tests use it; nothing it writes is committed.
//
//   node scripts/gen.mjs --mb 10                    .bench/mixed-10mb.geojson
//   node scripts/gen.mjs --mb 100 --kind points     .bench/points-100mb.geojson
//   node scripts/gen.mjs --features 1000000 --kind points
//   node scripts/gen.mjs --mb 10 --lines            newline-delimited

import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A small seeded generator (mulberry32), so a file can be made again.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const NAMES = ['Aster', 'Birch', 'Cedar', 'Dahlia', 'Elm', 'Fern', 'Gorse', 'Hazel'];

/**
 * Yields features without end. `kind` is points, lines, polygons or mixed
 * (six points and three lines for every polygon, about a third of the
 * bytes each).
 */
export function* features(kind = 'mixed', seed = 1) {
  const rand = random(seed);
  for (let i = 0; ; i++) {
    const x = -10 + rand() * 40;
    const y = 35 + rand() * 25;
    const pick = kind === 'mixed' ? i % 10 : -1;
    const type =
      kind === 'points' || (pick >= 0 && pick < 6)
        ? 'Point'
        : kind === 'lines' || (pick >= 6 && pick < 9)
          ? 'LineString'
          : 'Polygon';
    let geometry;
    if (type === 'Point') geometry = { type, coordinates: [r6(x), r6(y)] };
    else if (type === 'LineString') {
      // A street: a dozen steps of some tens of metres.
      const line = [[r6(x), r6(y)]];
      let px = x;
      let py = y;
      const heading = rand() * Math.PI * 2;
      for (let k = 0; k < 11; k++) {
        const turn = heading + (rand() - 0.5) * 0.8;
        px += Math.cos(turn) * 0.0006;
        py += Math.sin(turn) * 0.0004;
        line.push([r6(px), r6(py)]);
      }
      geometry = { type, coordinates: line };
    } else {
      // A building with a courtyard: an outer ring and a hole in it.
      const w = 0.0003 + rand() * 0.0004;
      const h = 0.0002 + rand() * 0.0003;
      const ring = (inset) => [
        [r6(x + inset), r6(y + inset)],
        [r6(x + w - inset), r6(y + inset * 0.9)],
        [r6(x + w - inset * 1.1), r6(y + h - inset)],
        [r6(x + w * 0.5), r6(y + h - inset * 0.8)],
        [r6(x + inset), r6(y + h - inset)],
        [r6(x + inset), r6(y + inset)],
      ];
      geometry = { type, coordinates: [ring(0), ring(Math.min(w, h) * 0.3).reverse()] };
    }
    yield {
      type: 'Feature',
      properties: {
        id: i,
        name: `${NAMES[i % NAMES.length]} ${i}`,
        value: Math.round(rand() * 1000),
      },
      geometry,
    };
  }
}

/** A FeatureCollection as text, of about `bytes` bytes or exactly `count` features. */
export function collection({ bytes = Infinity, count = Infinity, kind = 'mixed', seed = 1 }) {
  const parts = [];
  let size = 0;
  let n = 0;
  for (const feature of features(kind, seed)) {
    if (size >= bytes || n >= count) break;
    const text = JSON.stringify(feature);
    parts.push(text);
    size += text.length + 2;
    n++;
  }
  return `{"type":"FeatureCollection","features":[\n${parts.join(',\n')}\n]}\n`;
}

/** Writes a file a piece at a time, so a big one never has to fit in memory. */
export function write(
  path,
  { bytes = Infinity, count = Infinity, kind = 'mixed', seed = 1, lines = false },
) {
  const fd = openSync(path, 'w');
  let size = 0;
  let n = 0;
  let pending = lines ? '' : '{"type":"FeatureCollection","features":[\n';
  for (const feature of features(kind, seed)) {
    if (size >= bytes || n >= count) break;
    const text = JSON.stringify(feature);
    pending += lines ? `${text}\n` : n === 0 ? text : `,\n${text}`;
    size += text.length + 2;
    n++;
    if (pending.length > 1 << 20) {
      writeSync(fd, pending);
      pending = '';
    }
  }
  writeSync(fd, lines ? pending : `${pending}\n]}\n`);
  closeSync(fd);
  return { features: n, bytes: size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? undefined : process.argv[at + 1];
  };
  const kind = arg('kind') ?? 'mixed';
  const mb = arg('mb');
  const count = arg('features');
  const lines = process.argv.includes('--lines');
  const dir = fileURLToPath(new URL('../.bench/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const label = count ? `${Number(count) / 1e6}m` : `${mb ?? 10}mb`;
  const path = `${dir}${kind}-${label}.${lines ? 'ndjson' : 'geojson'}`;
  const made = write(path, {
    kind,
    lines,
    bytes: count ? Infinity : Number(mb ?? 10) * 1e6,
    count: count ? Number(count) : Infinity,
  });
  console.log(
    `${path}: ${made.features.toLocaleString('en-US')} features, ${(made.bytes / 1e6).toFixed(1)} MB`,
  );
}
