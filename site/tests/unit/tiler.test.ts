// The tiler, checked by reading its tiles back with the vector tile reader
// MapLibre uses.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { Builder } from '../../src/data/model.ts';
import { EXTENT, MAX_ZOOM } from '../../src/map/constants.ts';
import { Tiler } from '../../src/map/tiler.ts';

interface Read {
  id: number;
  type: number;
  /** Tile coordinates, one list per ring or line. */
  geometry: { x: number; y: number }[][];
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
      features.push({ id: f.id ?? -1, type: f.type, geometry });
    }
    out[name] = features;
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
  assert.ok(bytes.length < 1_000_000, `${bytes.length} bytes`);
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
