// Prints, as JSON, what the JavaScript package indexes for every geometry of
// vectors/decode.json that's on the globe: the bounds, the covering polygon,
// the centroid and the 2dsphere geometry. integrations/mongodb/test_parity.py
// compares the Python package's with it.
//   node integrations/scripts/index-geometries.mjs > index.json
import { readFileSync } from 'node:fs';
import { bounds, cover, centroid, sphereGeometry } from '../../src/js/src/geoindex.js';

const cases = JSON.parse(readFileSync(new URL('../../vectors/decode.json', import.meta.url), 'utf8')).cases;
const onGlobe = (g) => {
  const walk = (c) => (typeof c[0] === 'number' ? c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90 : c.every(walk));
  const geom = (m) => (m.type === 'GeometryCollection' ? m.geometries.every(geom) : walk(m.coordinates));
  return geom(g);
};
const out = [];
for (const c of cases) {
  if (c.kind !== 'geometry' || c.options || !onGlobe(c.geometry)) continue;
  const b = bounds(c.geometry);
  out.push({ string: c.string, bounds: b, cover: b && cover(b), centroid: centroid(c.geometry), sphere: sphereGeometry(c.geometry) });
}
process.stdout.write(JSON.stringify(out));
