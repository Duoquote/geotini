// The tiler, checked by reading its tiles back with the vector tile reader
// MapLibre uses.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { Builder } from '../../src/data/model.ts';
import { BUFFER, EXTENT, MAX_ZOOM } from '../../src/map/constants.ts';
import { Tiler } from '../../src/map/tiler.ts';

interface Read {
  id: number;
  type: number;
  /** Tile coordinates, one list per ring or line. */
  geometry: { x: number; y: number }[][];
  /**
   * How a point looks: its radius in px at the tile's zoom and at the next,
   * and its haze at the two, 0 for solid.
   */
  look: [number, number, number, number];
}

function layers(bytes: Uint8Array | null): Record<string, Read[]> {
  const out: Record<string, Read[]> = {};
  if (!bytes) return out;
  const tile = new VectorTile(new PbfReader(bytes));
  for (const [name, layer] of Object.entries(tile.layers)) {
    assert.equal(layer.extent, EXTENT);
    const features: Read[] = [];
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const geometry = f.loadGeometry().map((ring) => ring.map((p) => ({ x: p.x, y: p.y })));
      const { r0, r1, h0, h1 } = f.properties;
      features.push({
        id: f.id ?? -1,
        type: f.type,
        geometry,
        look: [Number(r0), Number(r1), Number(h0), Number(h1)],
      });
    }
    // The points of a tile are in `point0` or `point1`, by the tile's zoom.
    out[name.startsWith('point') ? 'point' : name] = features;
  }
  return out;
}

function tilerOf(geometries: unknown[]): Tiler {
  const b = new Builder();
  for (const g of geometries) b.add(g);
  return new Tiler(b.finish('collection'));
}

// Where a longitude and latitude fall in a tile, in tile units.
function inTile(lng: number, lat: number, z: number, x: number, y: number): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const wx = lng / 360 + 0.5;
  const wy = 0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI;
  return [Math.round((wx * 2 ** z - x) * EXTENT), Math.round((wy * 2 ** z - y) * EXTENT)];
}

test('a point is in the tile it falls in, with its row as its id', () => {
  const tiler = tilerOf([
    { type: 'Point', coordinates: [13.40495, 52.52001] },
    null,
    { type: 'Point', coordinates: [-122.42305, 37.82687] },
    {
      type: 'MultiPoint',
      coordinates: [
        [13.41, 52.52],
        [13.42, 52.53],
      ],
    },
  ]);
  assert.equal(tiler.points, 4);
  assert.equal(tiler.others, 0);
  // Berlin is in tile 10/550/335.
  const berlin = layers(tiler.tile(10, 550, 335));
  assert.deepEqual(Object.keys(berlin), ['point']);
  assert.deepEqual(
    berlin.point?.map((f) => f.id),
    [0, 3, 3],
  );
  assert.ok(berlin.point?.every((f) => f.type === 1));
  const [x, y] = inTile(13.40495, 52.52001, 10, 550, 335);
  assert.deepEqual(berlin.point?.[0]?.geometry, [[{ x, y }]]);
  // San Francisco is elsewhere, and row 2.
  const sf = layers(tiler.tile(10, 163, 395));
  assert.deepEqual(
    sf.point?.map((f) => f.id),
    [2],
  );
  assert.equal(tiler.tile(10, 0, 0), null);
  // In the world tile the three points in Berlin share one pixel, and the
  // first of them stands for all.
  assert.deepEqual(
    layers(tiler.tile(0, 0, 0))
      .point?.map((f) => f.id)
      .sort(),
    [0, 2],
  );
});

test('below zoom 16 a tile keeps one point per 2 by 2 pixels, and from there on all of them', () => {
  // 40,000 points in a patch 600 m wide: one pixel of a tile of zoom 8.
  const points = [];
  for (let i = 0; i < 40_000; i++) {
    points.push({
      type: 'Point',
      coordinates: [13.4 + (i % 200) * 0.00004, 52.5 + Math.floor(i / 200) * 0.000025],
    });
  }
  const tiler = tilerOf(points);
  const count = (z: number): number => {
    // Every tile of this zoom that the patch touches.
    const n = 2 ** z;
    const x0 = Math.floor(((13.4 / 360 + 0.5) * n * EXTENT - 64) / EXTENT);
    const x1 = Math.floor(((13.408 / 360 + 0.5) * n * EXTENT + 64) / EXTENT);
    let total = 0;
    for (let x = x0; x <= x1; x++) {
      for (let y = 0; y < n; y++) {
        const [, ty] = inTile(13.4, 52.5, z, x, y);
        if (ty < -EXTENT || ty > 2 * EXTENT) continue;
        total += layers(tiler.tile(z, x, y)).point?.length ?? 0;
      }
    }
    return total;
  };
  assert.ok(count(0) <= 4, `zoom 0 has ${count(0)}`);
  const at8 = count(8);
  const at12 = count(12);
  assert.ok(at8 < 50, `zoom 8 has ${at8}`);
  assert.ok(at12 > at8 && at12 < 5000, `zoom 12 has ${at12}`);
  // At zoom 16 nothing is left out. Points in the margin of two tiles are
  // in both, so the count can only be over.
  assert.ok(count(16) >= 40_000, `zoom 16 has ${count(16)}`);
  // Which point a crowded pixel keeps doesn't depend on the tile asked:
  // the same request gives the same bytes.
  assert.deepEqual(tiler.tile(8, 137, 83), tiler.tile(8, 137, 83));
});

test('a world of points makes a small world tile', () => {
  const b = new Builder();
  // mulberry32: small, seeded, and good enough to fill a map evenly.
  let a = 7;
  const random = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 300_000; i++) {
    b.add({ type: 'Point', coordinates: [random() * 360 - 180, random() * 160 - 80] });
  }
  const tiler = new Tiler(b.finish('collection'));
  const bytes = tiler.tile(0, 0, 0);
  assert.ok(bytes);
  const world = layers(bytes).point ?? [];
  // 264 by 264 cells at most, whatever the document holds.
  assert.ok(world.length <= 264 * 264 && world.length > 30_000, `${world.length} points`);
  // 19 bytes a point: its id, its place and how it looks.
  assert.ok(bytes.length < 1_400_000, `${bytes.length} bytes`);
  // The ids are real rows, each at most once per place.
  assert.ok(world.every((f) => f.id >= 0 && f.id < 300_000));
});

test('points near the antimeridian are in the margin of the tile across it', () => {
  const tiler = tilerOf([
    { type: 'Point', coordinates: [179.9, 0] },
    { type: 'Point', coordinates: [-179.9, 10] },
  ]);
  const west = layers(tiler.tile(3, 0, 3)).point ?? [];
  const east = layers(tiler.tile(3, 7, 3)).point ?? [];
  // Each edge tile has its own point, and the other one just outside it.
  assert.deepEqual(west.map((f) => f.id).sort(), [0, 1]);
  assert.deepEqual(east.map((f) => f.id).sort(), [0, 1]);
  assert.ok(west.some((f) => (f.geometry[0]?.[0]?.x ?? 0) < 0));
  assert.ok(east.some((f) => (f.geometry[0]?.[0]?.x ?? 0) > EXTENT));
  // A longitude past 180 comes back in on the other side.
  const wrapped = tilerOf([{ type: 'Point', coordinates: [190, 0] }]);
  assert.equal(
    layers(wrapped.tile(1, 0, 0)).point?.length ?? layers(wrapped.tile(1, 0, 1)).point?.length,
    1,
  );
});

test('lines and polygons go to the shape layer, with their rows as ids', () => {
  const tiler = tilerOf([
    { type: 'Point', coordinates: [13.4, 52.52] },
    {
      type: 'LineString',
      coordinates: [
        [13.39, 52.51],
        [13.41, 52.53],
      ],
    },
    {
      type: 'Polygon',
      coordinates: [
        [
          [13.3, 52.4],
          [13.5, 52.4],
          [13.5, 52.6],
          [13.3, 52.6],
          [13.3, 52.4],
        ],
        [
          [13.38, 52.5],
          [13.38, 52.54],
          [13.42, 52.54],
          [13.42, 52.5],
          [13.38, 52.5],
        ],
      ],
    },
    null,
    {
      type: 'MultiLineString',
      coordinates: [
        [
          [13.39, 52.52],
          [13.41, 52.52],
        ],
        [
          [13.4, 52.515],
          [13.4, 52.525],
        ],
      ],
    },
  ]);
  assert.equal(tiler.points, 1);
  assert.equal(tiler.others, 3);
  const tile = layers(tiler.tile(10, 550, 335));
  assert.deepEqual(Object.keys(tile).sort(), ['point', 'shape']);
  assert.deepEqual(
    tile.point?.map((f) => f.id),
    [0],
  );
  const shapes = tile.shape ?? [];
  assert.deepEqual(shapes.map((f) => [f.id, f.type]).sort(), [
    [1, 2],
    [2, 3],
    [4, 2],
  ]);
  // The polygon has its hole.
  assert.equal(shapes.find((f) => f.id === 2)?.geometry.length, 2);
  assert.equal(shapes.find((f) => f.id === 4)?.geometry.length, 2);
  // The deepest tiles are made too: the one the line's middle is in.
  const deep = 2 ** MAX_ZOOM;
  const sin = Math.sin((52.52 * Math.PI) / 180);
  const dx = Math.floor((13.4 / 360 + 0.5) * deep);
  const dy = Math.floor((0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI) * deep);
  assert.ok(layers(tiler.tile(MAX_ZOOM, dx, dy)).shape?.some((f) => f.id === 1));
});

test('a GeometryCollection is taken apart: its points to the points, the rest to the shapes', () => {
  const tiler = tilerOf([
    {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Point', coordinates: [13.4, 52.52] },
        {
          type: 'MultiPoint',
          coordinates: [
            [13.401, 52.52],
            [13.402, 52.52],
          ],
        },
        {
          type: 'LineString',
          coordinates: [
            [13.39, 52.51],
            [13.41, 52.53],
          ],
        },
        {
          type: 'GeometryCollection',
          geometries: [{ type: 'Point', coordinates: [13.403, 52.52] }],
        },
      ],
    },
    { type: 'Point', coordinates: [13.4005, 52.52] },
  ]);
  assert.equal(tiler.points, 5);
  assert.equal(tiler.others, 1);
  const tile = layers(tiler.tile(14, 8801, 5373));
  assert.deepEqual(tile.point?.map((f) => f.id).sort(), [0, 0, 0, 0, 1]);
  assert.deepEqual(
    tile.shape?.map((f) => f.id),
    [0],
  );
});

test('an empty document has no tiles', () => {
  const tiler = new Tiler(new Builder().finish('collection'));
  assert.equal(tiler.tile(0, 0, 0), null);
  assert.equal(tilerOf([null, { type: 'Point', coordinates: [] }]).tile(0, 0, 0), null);
});

test('a point is told how to look by what is around it', () => {
  // One point far from any other, and a field of points around Berlin: a
  // grid of 200 by 200 over 2 degrees, about 3 a pixel in the world tile.
  const points: unknown[] = [{ type: 'Point', coordinates: [-100, 40] }];
  for (let i = 0; i < 40_000; i++) {
    points.push({
      type: 'Point',
      coordinates: [12.4 + (i % 200) * 0.01, 51.8 + Math.floor(i / 200) * 0.007],
    });
  }
  const tiler = tilerOf(points);
  const world = layers(tiler.tile(0, 0, 0)).point ?? [];
  // A point alone: 3 px at this zoom and the next, and solid.
  const alone = world.find((f) => f.id === 0);
  assert.deepEqual(alone?.look, [3, 3, 0, 0]);
  const field = world.filter((f) => f.id !== 0);
  // 2 degrees are under 3 px there. The few points kept of it stand apart,
  // and each stands for thousands: solid, and bigger than a point alone.
  assert.ok(field.length > 0 && field.length < 10);
  for (const f of field) {
    const [r0, , h0] = f.look;
    assert.ok(r0 > 3 && r0 <= 4.5 && h0 === 0, String(f.look));
  }
  // The points of a tile that are well inside the field, away from its edges.
  const inside = (z: number, x: number, y: number): Read[] => {
    const [x0, y0] = inTile(12.9, 52.9, z, x, y);
    const [x1, y1] = inTile(13.9, 52.1, z, x, y);
    return (layers(tiler.tile(z, x, y)).point ?? []).filter((f) => {
      const p = f.geometry[0]?.[0];
      return p && p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1 && p.x >= 0 && p.x < EXTENT;
    });
  };
  const near = (v: number, from: number, to: number): boolean => v >= from && v <= to;
  // At zoom 6 the field is 180 by 210 px, about 270 points a block. A block
  // keeps 64, one in every 2 by 2 px, so each stands for four. They are
  // packed dots with three quarters of the haze, and at the next zoom, twice
  // as far apart and each all there is for its 4 by 4 px, twice as big with
  // all of it.
  const z6 = inside(6, 34, 20);
  assert.ok(z6.length > 20);
  for (const f of z6) {
    const [r0, r1, h0, h1] = f.look;
    assert.ok(near(r0, 1, 1.1) && near(r1, 1.9, 2.15), String(f.look));
    assert.ok(near(h0, 0.65, 0.85) && near(h1, 0.9, 1), String(f.look));
    // A point that stands for others is in the middle of its 2 by 2 px.
    const p = f.geometry[0]?.[0];
    assert.ok(p && (p.x + BUFFER) % 16 === 8 && (p.y + BUFFER) % 16 === 8, JSON.stringify(p));
  }
  // Two levels in, the same ground is 16 times the pixels: 17 points a
  // block, every one of them kept and where it is. Small dots with half the
  // haze, and bigger and nearly solid at the next zoom.
  const z8 = inside(8, 137, 83);
  assert.ok(z8.length > 20);
  for (const f of z8) {
    const [r0, r1, h0, h1] = f.look;
    assert.ok(near(r0, 1.1, 1.6) && near(r1, 1.9, 2.9), String(f.look));
    assert.ok(near(h0, 0.35, 0.65) && near(h1, 0, 0.25), String(f.look));
  }
  assert.ok(z8.some((f) => ((f.geometry[0]?.[0]?.x ?? 0) + BUFFER) % 16 !== 8));
  // And at zoom 10 the points are 7 px apart, one or two a block: nearly
  // the size of a point alone, which is what they are at the next zoom.
  const z10 = inside(10, 550, 335);
  assert.ok(z10.length > 20);
  for (const f of z10) {
    const [r0, r1, h0, h1] = f.look;
    assert.ok(near(r0, 2.5, 3.9) && r1 === 4.25, String(f.look));
    assert.ok(near(h0, 0, 0.1) && h1 === 0, String(f.look));
  }
  // From zoom 16 on a tile has every point, at the size of a point alone.
  const sin = Math.sin((52.5 * Math.PI) / 180);
  const x16 = Math.floor((13.4 / 360 + 0.5) * 2 ** 16);
  const y16 = Math.floor((0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI) * 2 ** 16);
  const z16 = layers(tiler.tile(16, x16, y16)).point ?? [];
  assert.ok(z16.length > 0);
  for (const f of z16) assert.deepEqual(f.look, [5, 5, 0, 0]);
});

test('the points on the edge of a field look like the ones inside it', () => {
  // A field that ends in the middle of a tile: 31,250 points over 2.5 by
  // 1.25 degrees, and nothing east of 15 degrees.
  const points: unknown[] = [];
  for (let i = 0; i < 31_250; i++) {
    points.push({
      type: 'Point',
      coordinates: [12.5 + (i % 250) * 0.01, 51.5 + Math.floor(i / 250) * 0.01],
    });
  }
  const tiler = tilerOf(points);
  // At zoom 6 a hundredth of a degree is 0.9 px: every 2 by 2 px is full.
  const tile = layers(tiler.tile(6, 34, 21)).point ?? [];
  const [edge] = inTile(14.99, 52, 6, 34, 21);
  const [, top] = inTile(13, 52.7, 6, 34, 21);
  const [, bottom] = inTile(13, 51.6, 6, 34, 21);
  const row = tile.filter((f) => {
    const p = f.geometry[0]?.[0];
    return p && p.y > top && p.y < bottom && p.x > edge - 400 && p.x <= edge;
  });
  assert.ok(row.length > 100, String(row.length));
  // Packed dots, all of them: 1.05 px, in steps of 1/32.
  for (const f of row) assert.equal(f.look[0], 34 / 32, JSON.stringify(f));
});

test('two tiles say the same about the points on the edge between them', () => {
  // A dense field across the line between tiles 5/17/10 and 5/18/10, which
  // is at 22.5 degrees east: 90 px wide there, so several blocks each way.
  const points: unknown[] = [];
  for (let i = 0; i < 40_000; i++) {
    points.push({
      type: 'Point',
      coordinates: [21.5 + (i % 200) * 0.01, 51.0 + Math.floor(i / 200) * 0.01],
    });
  }
  const tiler = tilerOf(points);
  const west = layers(tiler.tile(5, 17, 10)).point ?? [];
  const east = layers(tiler.tile(5, 18, 10)).point ?? [];
  // The margin of each holds points of the other. A point that both have
  // looks the same and is at the same place in both: the blocks and the
  // 2 by 2 px of the two tiles are the same ground. Away from the field's
  // own edges, that is, where a block's neighbours are like it.
  const [, top] = inTile(22.5, 52.6, 5, 18, 10);
  const [, bottom] = inTile(22.5, 51.4, 5, 18, 10);
  const byId = new Map(west.map((f) => [f.id, f]));
  const shared = east.filter((f) => {
    const y = f.geometry[0]?.[0]?.y ?? 0;
    return byId.has(f.id) && y > top && y < bottom;
  });
  assert.ok(shared.length > 10, String(shared.length));
  for (const f of shared) {
    const other = byId.get(f.id);
    assert.deepEqual(f.look, other?.look, `row ${f.id}`);
    const here = f.geometry[0]?.[0];
    const there = other?.geometry[0]?.[0];
    assert.deepEqual([here?.x, here?.y], [(there?.x ?? 0) - EXTENT, there?.y], `row ${f.id}`);
  }
});
