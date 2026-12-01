// Compiles against the published types through the package's own name, the
// way an app resolves them: `npx tsc -p test/types`.
import { encode, decode, encodeLine, decodeLine, GeotiniError, type Geometry, type GeotiniErrorCode, type Polygon } from '@duoquote/geotini';
import * as ref from '@duoquote/geotini/reference';

const poly: Polygon = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
const s: string = encode(poly, { precision: 6, zPrecision: 1, checksum: true, favor: 'size' });
const g: Geometry = decode(s);
if (g.type === 'Polygon') g.coordinates[0][0][1].toFixed();
encode({ type: 'Feature', properties: { a: 1 }, geometry: g }, 6);
const line: number[][] = decodeLine(encodeLine([[38.5, -120.2], [40.7, -120.95]] as const));
try {
  decode('');
} catch (e) {
  if (e instanceof GeotiniError) {
    const code: GeotiniErrorCode = e.code;
    code.toLowerCase();
  }
}
// @ts-expect-error favor is 'size' or 'speed'
encode(g, { favor: 'small' });

ref.encode(g, { precision: 5, mode: 3 }, (label: string, bits: string) => label + bits);
ref.decode(s).type;
const k: number = ref.KI[5] + ref.divSlope(1, 2) + ref.crc32c('x');
try { ref.decode(''); } catch (e) { if (e instanceof ref.GeotiniError) e.code.toLowerCase(); }
