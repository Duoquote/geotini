// Decoded numbers are exactly what polytini (Google's polyline algorithm)
// gives for the same points at the same precision, by Object.is: the same
// rounding, half away from zero, and the same division on the way back.
import { test, exact } from './lib.js';
import * as Polytini from '@duoquote/polytini';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { lines } from './corpus.js';

const want = (pts, p) => Polytini.decode(Polytini.encode(pts, p), p);

test('ties, -0, poles and the antimeridian at precisions 0 to 10, every favor setting', () => {
  const edge = [
    [0, 0], [-0, -0], [0.000005, -0.000005], [0.000015, -0.000015], [0.000004999999999, -0.000004999999999],
    [90, 180], [-90, -180], [89.99999, -179.99999], [-89.99999, 179.99999],
    [0.5, -0.5], [1.5, -1.5], [2.5, -2.5], [12.345678901234, -98.765432109876],
    [51.500005, -0.100005], [-33.868825, 151.209295], [64.146582, -21.942635],
    [35.676192, 139.650311], [-54.801912, -68.302951], [0, 180], [0, -180],
  ];
  for (let p = 0; p <= 10; p++) {
    const w = want(edge, p);
    for (const favor of [undefined, 'size', 'speed']) {
      const s = Fast.encodeLine(edge, { precision: p, favor });
      exact(Fast.decodeLine(s), w, `Fast p=${p} favor=${favor}`);
      exact(Ref.decodeLine(s), w, `Ref(Fast) p=${p} favor=${favor}`);
    }
    exact(Fast.decodeLine(Ref.encodeLine(edge, p)), w, `Fast(Ref) p=${p}`);
  }
});

test('wide strings: points off the globe and integers past 32 bits', () => {
  const pts = [[0, 0], [500, -1000], [1e6, -1e6], [-1e7, 1e7], [0, 0]];
  for (const p of [0, 5, 7, 8]) {
    const s = Fast.encodeLine(pts, p);
    exact(Fast.decodeLine(s), want(pts, p), `wide p=${p}`);
    exact(Ref.decodeLine(s), want(pts, p), `wide Ref p=${p}`);
  }
});

test('every corpus line matches polytini on both decoders, every favor setting', () => {
  let n = 0;
  for (const { name, precision, points } of lines()) {
    const w = want(points, precision);
    for (const favor of [undefined, 'size', 'speed']) {
      const s = Fast.encodeLine(points, { precision, favor });
      exact(Fast.decodeLine(s), w, `${name} #${n} favor=${favor}`);
      exact(Ref.decodeLine(s), w, `${name} #${n} Ref favor=${favor}`);
    }
    n++;
  }
});
