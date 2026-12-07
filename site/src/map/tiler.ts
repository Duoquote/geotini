// Cuts the document into vector tiles for the map.
//
// Lines and polygons go through geojson-vt, which clips and simplifies them
// per zoom level. Points don't: geojson-vt never drops a point, so its
// world-level tile of a million points holds all million. Here the points
// stay in two typed arrays with a grid over them, and a tile takes the ones
// inside it, at most one per 2 by 2 pixels below zoom 16. A circle is 5 to
// 10 px wide, so a tile looks the same with the rest left out.
//
// A point that is kept says how crowded its surroundings are, in a property
// `d`: the map draws crowded points small and faint and lone ones big, so a
// hundred thousand points read as more and less dense, not as one slab.
//
// A tile has two layers: `shape` (what geojson-vt made) and its points, in
// `point0` for a tile of an even zoom and `point1` for one of an odd zoom.
// The points a thinned tile kept are 2 px apart at the tile's zoom and 4 px
// apart just before the next one, and the map sizes them by how far in it
// is from there. A style can't ask a tile its zoom, so the two kinds get a
// layer each (map/engine.ts). Every feature's id is its row in the model.

import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { geometryAt } from '../data/model.ts';
import type { ModelArrays } from '../data/types.ts';

import { BUFFER, DENSITY_MAX, EXTENT, MAX_ZOOM } from './constants.ts';
// From this zoom on a tile has every point. One tile of zoom 16 is about
// 600 m wide.
const THIN_BELOW = 16;
// Tile units per cell of the thinning grid: 2 px of a 512 px tile.
const CELL = 16;
const CELLS = Math.ceil((EXTENT + 2 * BUFFER) / CELL);
// Points are counted in blocks of 16 by 16 px, 128 tile units. The margin is
// half a block, so the blocks of two neighbouring tiles are the same squares
// of ground and count the same points.
const BLOCK_SHIFT = 7;
const BLOCKS = (EXTENT + 2 * BUFFER) >> BLOCK_SHIFT;

const POINT = 1;
const MULTIPOINT = 2;
const COLLECTION = 7;

// Longitudes past 180 come back in on the other side.
function mercatorX(lng: number): number {
  const x = lng / 360 + 0.5;
  return x - Math.floor(x);
}

function mercatorY(lat: number): number {
  const sin = Math.sin((lat * Math.PI) / 180);
  const y = 0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI;
  return y < 0 ? 0 : y > 1 ? 1 : y;
}

// The few bytes of a vector tile that hold one layer of points, written
// by hand: no object per point on the way.
class PointLayer {
  private bytes = new Uint8Array(4096);
  private length = 0;
  count = 0;

  /** `d` is the point's density class, 0 to DENSITY_MAX. */
  add(id: number, x: number, y: number, d: number): void {
    if (this.length + 28 > this.bytes.length) {
      const bigger = new Uint8Array(this.bytes.length * 2);
      bigger.set(this.bytes);
      this.bytes = bigger;
    }
    const b = this.bytes;
    let n = this.length;
    // Feature: field 2 of the layer. Its length byte is filled in below.
    b[n++] = 0x12;
    const lengthAt = n++;
    // id: field 1.
    b[n++] = 0x08;
    let v = id;
    while (v > 0x7f) {
      b[n++] = (v & 0x7f) | 0x80;
      v = Math.floor(v / 128);
    }
    b[n++] = v;
    // tags: field 2, the index of the key "d" and of its value. The values
    // are the numbers from 0 up, so a number is its own index.
    b[n++] = 0x12;
    b[n++] = 2;
    b[n++] = 0;
    b[n++] = d;
    // type: field 3, POINT.
    b[n++] = 0x18;
    b[n++] = 1;
    // geometry: field 4, one MoveTo and the zigzagged x and y.
    b[n++] = 0x22;
    const geometryAtByte = n++;
    b[n++] = 9;
    let zx = (x << 1) ^ (x >> 31);
    while (zx > 0x7f) {
      b[n++] = (zx & 0x7f) | 0x80;
      zx >>>= 7;
    }
    b[n++] = zx;
    let zy = (y << 1) ^ (y >> 31);
    while (zy > 0x7f) {
      b[n++] = (zy & 0x7f) | 0x80;
      zy >>>= 7;
    }
    b[n++] = zy;
    b[geometryAtByte] = n - geometryAtByte - 1;
    b[lengthAt] = n - lengthAt - 1;
    this.length = n;
    this.count++;
  }

  /** The layer as a tile's bytes: a Tile message with this one layer, `point0` or `point1`. */
  finish(odd: boolean): Uint8Array {
    const name = [0x70, 0x6f, 0x69, 0x6e, 0x74, odd ? 0x31 : 0x30];
    const head = [0x78, 0x02, 0x0a, name.length, ...name];
    // keys: field 3, the one key. values: field 4, the numbers 0 to
    // DENSITY_MAX, each a Value with its uint_value (field 5) set.
    const tail = [0x1a, 0x01, 0x64];
    for (let d = 0; d <= DENSITY_MAX; d++) tail.push(0x22, 0x02, 0x28, d);
    tail.push(0x28, ...varint(EXTENT));
    const body = head.length + this.length + tail.length;
    const size = varint(body);
    const out = new Uint8Array(1 + size.length + body);
    let n = 0;
    out[n++] = 0x1a;
    out.set(size, n);
    n += size.length;
    out.set(head, n);
    n += head.length;
    out.set(this.bytes.subarray(0, this.length), n);
    n += this.length;
    out.set(tail, n);
    return out;
  }
}

function varint(value: number): number[] {
  const out: number[] = [];
  while (value > 0x7f) {
    out.push((value & 0x7f) | 0x80);
    value = Math.floor(value / 128);
  }
  out.push(value);
  return out;
}

/**
 * How crowded it is around a place of a tile: twice the binary logarithm
 * of the points per block there, so 0 for one point in 16 by 16 px, 12 for
 * 64 (one in every 2 by 2 px, which is all a thinned tile keeps), and 2
 * more for each doubling. The count is read between the centers of the four
 * nearest blocks, so the classes don't change in squares.
 */
function density(blocks: Float64Array, tx: number, ty: number): number {
  const fx = Math.min(BLOCKS - 1, Math.max(0, (tx + BUFFER) / (1 << BLOCK_SHIFT) - 0.5));
  const fy = Math.min(BLOCKS - 1, Math.max(0, (ty + BUFFER) / (1 << BLOCK_SHIFT) - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(BLOCKS - 1, x0 + 1);
  const y1 = Math.min(BLOCKS - 1, y0 + 1);
  const wx = fx - x0;
  const wy = fy - y0;
  const count =
    (blocks[y0 * BLOCKS + x0]! * (1 - wx) + blocks[y0 * BLOCKS + x1]! * wx) * (1 - wy) +
    (blocks[y1 * BLOCKS + x0]! * (1 - wx) + blocks[y1 * BLOCKS + x1]! * wx) * wy;
  if (count <= 1) return 0;
  return Math.min(DENSITY_MAX, Math.round(2 * Math.log2(count)));
}

export class Tiler {
  // Every point of the document: where it is in the unit square of web
  // mercator, and the row it belongs to.
  private px: Float64Array;
  private py: Float64Array;
  private pid: Uint32Array;
  // A grid over the points' bounding box: `order` lists the points cell by
  // cell, and cell c has the ones from cellStart[c] to cellStart[c + 1].
  private grid = 1;
  private minX = 0;
  private minY = 0;
  private scaleX = 0;
  private scaleY = 0;
  private cellStart = new Uint32Array(2);
  private order = new Uint32Array(0);
  private shapes: GeoJSONVT | null = null;
  private seen = new Uint8Array(CELLS * CELLS);
  // How many points each block of the tile being made has, and the points
  // kept for it: id, place and block, until their classes are known.
  private blocks = new Float64Array(BLOCKS * BLOCKS);
  private kept = new Int32Array(4 * 1024);
  private nKept = 0;
  // After an edit: where each row given at the start is now, -1 for one
  // that is gone or was changed, and the features added or changed since.
  private remap: Int32Array | null = null;
  private extra: Tiler | null = null;
  /** Points and other features given to the tiler. */
  readonly points: number;
  readonly others: number;

  /**
   * `ids` gives each row the id its features have in the tiles, when that
   * isn't the row itself: the features of a patch.
   */
  constructor(m: ModelArrays, ids: Uint32Array | null = null) {
    const idOf = (row: number): number => (ids ? ids[row]! : row);
    // Count first, so the arrays are made once at their size.
    let points = 0;
    let others = 0;
    const loose: number[] = [];
    for (let row = 0; row < m.count; row++) {
      const type = m.type[row]!;
      if (type === POINT || type === MULTIPOINT) {
        points += (m.start[row + 1]! - m.start[row]!) / m.stride[row]!;
      } else if (type !== 0) others++;
    }
    // A GeometryCollection is taken apart: its points go with the points.
    const members: { type: 'Feature'; id: number; properties: null; geometry: unknown }[] = [];
    const split = (g: unknown, row: number): void => {
      const geometry = g as { type: string; coordinates: unknown; geometries: unknown[] };
      if (geometry.type === 'GeometryCollection') {
        for (const member of geometry.geometries) split(member, row);
      } else if (geometry.type === 'Point') {
        const p = geometry.coordinates as number[];
        if (p.length >= 2) loose.push(p[0]!, p[1]!, idOf(row));
      } else if (geometry.type === 'MultiPoint') {
        for (const p of geometry.coordinates as number[][]) loose.push(p[0]!, p[1]!, idOf(row));
      } else members.push({ type: 'Feature', id: idOf(row), properties: null, geometry });
    };

    const px = (this.px = new Float64Array(points));
    const py = (this.py = new Float64Array(points));
    const pid = (this.pid = new Uint32Array(points));
    const rows = new Uint32Array(others);
    let np = 0;
    let no = 0;
    for (let row = 0; row < m.count; row++) {
      const type = m.type[row]!;
      if (type === POINT || type === MULTIPOINT) {
        const stride = m.stride[row]!;
        for (let i = m.start[row]!; i < m.start[row + 1]!; i += stride) {
          px[np] = mercatorX(m.coords[i]!);
          py[np] = mercatorY(m.coords[i + 1]!);
          pid[np++] = idOf(row);
        }
      } else if (type === COLLECTION) {
        split(geometryAt(m, row), row);
      } else if (type !== 0) rows[no++] = row;
    }
    if (loose.length > 0) {
      const extra = loose.length / 3;
      const all = np + extra;
      this.px = new Float64Array(all);
      this.py = new Float64Array(all);
      this.pid = new Uint32Array(all);
      this.px.set(px.subarray(0, np));
      this.py.set(py.subarray(0, np));
      this.pid.set(pid.subarray(0, np));
      for (let k = 0; k < extra; k++) {
        this.px[np] = mercatorX(loose[k * 3]!);
        this.py[np] = mercatorY(loose[k * 3 + 1]!);
        this.pid[np++] = loose[k * 3 + 2]!;
      }
    }
    this.points = np;
    this.others = no + members.length;
    this.index();

    if (this.others > 0) {
      // geojson-vt wants GeoJSON. A million features as objects would cost
      // more memory than everything else here, so it gets an array that
      // makes each feature when it is asked for it: geojson-vt reads them
      // one by one and keeps its own compact copy.
      const plain = no;
      const features = new Proxy([] as unknown[], {
        get(target, key, receiver) {
          if (key === 'length') return plain + members.length;
          if (typeof key === 'string') {
            const i = Number(key);
            if (Number.isInteger(i) && i >= 0) {
              if (i >= plain) return members[i - plain];
              const row = rows[i]!;
              return {
                type: 'Feature',
                id: idOf(row),
                properties: null,
                geometry: geometryAt(m, row),
              };
            }
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      this.shapes = new GeoJSONVT(
        // The proxy stands in for an array of features.
        { type: 'FeatureCollection', features: features as never },
        {
          maxZoom: MAX_ZOOM,
          extent: EXTENT,
          buffer: BUFFER,
        },
      );
    }
  }

  private index(): void {
    const n = this.points;
    if (n === 0) return;
    const { px, py } = this;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = px[i]!;
      const y = py[i]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // About 16 points a cell when they are spread evenly.
    const grid = (this.grid = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(n / 16)))));
    this.minX = minX;
    this.minY = minY;
    this.scaleX = maxX > minX ? grid / (maxX - minX) : 0;
    this.scaleY = maxY > minY ? grid / (maxY - minY) : 0;
    const cells = grid * grid;
    const cellStart = (this.cellStart = new Uint32Array(cells + 1));
    const cellOf = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const cx = Math.min(grid - 1, Math.floor((px[i]! - minX) * this.scaleX));
      const cy = Math.min(grid - 1, Math.floor((py[i]! - minY) * this.scaleY));
      const c = cy * grid + cx;
      cellOf[i] = c;
      cellStart[c + 1]!++;
    }
    for (let c = 0; c < cells; c++) cellStart[c + 1]! += cellStart[c]!;
    const next = cellStart.slice(0, cells);
    const order = (this.order = new Uint32Array(n));
    // In row order inside a cell, so the point a crowded pixel keeps is the
    // same one whichever tile asks.
    for (let i = 0; i < n; i++) order[next[cellOf[i]!]!++] = i;
  }

  /**
   * An edit, without building everything again. `remap` says where each
   * row this tiler was made from is now, with -1 for a row that is gone or
   * was changed, and `extra` has the features added or changed since, each
   * with its row as its id. A tile is then this tiler's features under
   * their new rows, and the extra ones. Every patch replaces the one
   * before: the data worker counts from the document it sent whole.
   *
   * Building the index of the 100 MB file takes 0.6 s, and a patch of one
   * feature takes under a millisecond.
   */
  patch(remap: Int32Array | null, extra: Tiler | null): void {
    this.remap = remap;
    this.extra = extra;
  }

  /**
   * Puts the points of a tile into the lists of `into`, the tiler whose
   * tile it is: the count of each block, and the points that are kept.
   */
  private gather(into: Tiler, z: number, x: number, y: number, remap: Int32Array | null): void {
    if (this.points === 0) return;
    const { px, py, pid, order, cellStart, grid } = this;
    const { seen, blocks } = into;
    const z2 = 2 ** z;
    const margin = BUFFER / EXTENT;
    const thin = z < THIN_BELOW;
    let kept = into.kept;
    let n = into.nKept;
    const y0 = (y - margin) / z2;
    const y1 = (y + 1 + margin) / z2;
    // The world repeats sideways: a tile at its edge also shows, in its
    // margin, the points just across the antimeridian.
    for (let shift = -1; shift <= 1; shift++) {
      const x0 = (x - margin) / z2 - shift;
      const x1 = (x + 1 + margin) / z2 - shift;
      if (x1 < 0 || x0 > 1) continue;
      const cx0 = Math.max(0, Math.floor((x0 - this.minX) * this.scaleX));
      const cx1 = Math.min(grid - 1, Math.floor((x1 - this.minX) * this.scaleX));
      const cy0 = Math.max(0, Math.floor((y0 - this.minY) * this.scaleY));
      const cy1 = Math.min(grid - 1, Math.floor((y1 - this.minY) * this.scaleY));
      for (let cy = cy0; cy <= cy1; cy++) {
        for (
          let k = cellStart[cy * grid + cx0]!, end = cellStart[cy * grid + cx1 + 1]!;
          k < end;
          k++
        ) {
          const i = order[k]!;
          const wx = px[i]!;
          const wy = py[i]!;
          if (wx < x0 || wx >= x1 || wy < y0 || wy >= y1) continue;
          let id = pid[i]!;
          if (remap) {
            // A row that is gone, or drawn from the patch's features.
            const now = remap[id]!;
            if (now < 0) continue;
            id = now;
          }
          const tx = Math.round(((wx + shift) * z2 - x) * EXTENT);
          const ty = Math.round((wy * z2 - y) * EXTENT);
          // Every point counts for its block, also the ones left out below.
          const bx = Math.min(BLOCKS - 1, Math.max(0, (tx + BUFFER) >> BLOCK_SHIFT));
          const by = Math.min(BLOCKS - 1, Math.max(0, (ty + BUFFER) >> BLOCK_SHIFT));
          blocks[by * BLOCKS + bx]!++;
          if (thin) {
            const cell =
              Math.floor((ty + BUFFER) / CELL) * CELLS + Math.floor((tx + BUFFER) / CELL);
            if (seen[cell] === 1) continue;
            seen[cell] = 1;
          }
          if (n + 3 > kept.length) {
            const bigger = new Int32Array(kept.length * 2);
            bigger.set(kept);
            kept = into.kept = bigger;
          }
          kept[n++] = id;
          kept[n++] = tx;
          kept[n++] = ty;
        }
      }
    }
    into.nKept = n;
  }

  /** The points of a tile as a layer, or null when it has none. */
  private pointTile(z: number, x: number, y: number): Uint8Array | null {
    const { extra, blocks } = this;
    if (this.points === 0 && !extra?.points) return null;
    blocks.fill(0);
    this.nKept = 0;
    if (z < THIN_BELOW) this.seen.fill(0);
    // The patch's points first: where a tile keeps one point of several,
    // it keeps the one that was just drawn or moved.
    extra?.gather(this, z, x, y, null);
    this.gather(this, z, x, y, this.remap);
    const layer = new PointLayer();
    const kept = this.kept;
    for (let k = 0; k < this.nKept; k += 3) {
      const tx = kept[k + 1]!;
      const ty = kept[k + 2]!;
      layer.add(kept[k]!, tx, ty, density(blocks, tx, ty));
    }
    return layer.count > 0 ? layer.finish(z % 2 === 1) : null;
  }

  /** The lines and polygons of a tile, as geojson-vt has them. */
  private shapeTile(z: number, x: number, y: number): ShapeFeature[] {
    const made = this.shapes?.getTile(z, x, y);
    return made ? (made.features as unknown as ShapeFeature[]) : [];
  }

  /** A tile as the bytes of a Mapbox Vector Tile, or null when it is empty. */
  tile(z: number, x: number, y: number): Uint8Array | null {
    const points = this.pointTile(z, x, y);
    const { remap, extra } = this;
    let features = this.shapeTile(z, x, y);
    if (remap && features.length > 0) {
      // geojson-vt keeps its tiles, so a feature that moved to another row
      // is copied, not changed.
      const moved: ShapeFeature[] = [];
      for (const f of features) {
        const row = remap[f.id]!;
        if (row >= 0) moved.push(row === f.id ? f : { ...f, id: row });
      }
      features = moved;
    }
    const more = extra ? extra.shapeTile(z, x, y) : [];
    if (more.length > 0) features = features.length > 0 ? [...features, ...more] : more;
    const shapes =
      features.length > 0
        ? fromGeojsonVt({ shape: { features } as never }, { version: 2, extent: EXTENT })
        : null;
    if (!points) return shapes;
    if (!shapes) return points;
    // A tile is a list of layers, so two tiles one after the other are one
    // tile with the layers of both.
    const both = new Uint8Array(points.length + shapes.length);
    both.set(shapes);
    both.set(points, shapes.length);
    return both;
  }
}

/** What a tile of geojson-vt holds for one feature. Only the id is read here. */
interface ShapeFeature {
  id: number;
}
