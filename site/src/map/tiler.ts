// Cuts the document into vector tiles for the map.
//
// Lines and polygons go through geojson-vt, which clips and simplifies them
// per zoom level. Points don't: geojson-vt never drops a point, so its
// world-level tile of a million points holds all million. Here the points
// stay in two typed arrays with a grid over them, and a tile takes the ones
// inside it, at most one per 2 by 2 pixels below zoom 16. A circle is 5 to
// 10 px wide, so a tile looks the same with the rest left out.
//
// A point that is kept is told how to look, from two things about its
// surroundings: how crowded the kept points are there, and how many points
// of the document each of them stands for. Crowded points are small and
// faint, less faint the more they stand for, and lone ones are big and
// solid, so a hundred thousand points read as more and less dense, not as
// one slab. `look` below has the numbers.
//
// A tile has two layers: `shape` (what geojson-vt made) and its points, in
// `point0` for a tile of an even zoom and `point1` for one of an odd zoom.
// A tile is on the map from its own zoom to the next, at up to twice its
// size, and its points drift apart on the way. So each point has its radius
// and its haze twice, for the tile's zoom and for the next one, and the map
// draws what is between (map/engine.ts). A style can't ask a tile its zoom,
// which is why the two kinds get a layer each. Every feature's id is its
// row in the model.

import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { geometryAt } from '../data/model.ts';
import type { ModelArrays } from '../data/types.ts';

import { BUFFER, EXTENT, MAX_ZOOM } from './constants.ts';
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
const BLOCKS2 = BLOCKS * BLOCKS;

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

// What a point of a tile carries: its radius in px and its haze, each at the
// tile's zoom and at the next. All four are steps of 1/32, and the values of
// a layer are those steps, 0 to 255 of them as floats. A property is then
// one or two bytes, and the map reads a number it can use as it is. The
// paint has no arithmetic in it for that reason: MapLibre sends a layer's
// expressions along with every tile, and reading them back is main-thread
// time. With the classes worked out in the style, a tile cost 5 times what
// it costs now.
const STEPS = 32;
const KEYS = ['r0', 'r1', 'h0', 'h1'].flatMap((key) => [
  0x1a,
  2,
  key.charCodeAt(0),
  key.charCodeAt(1),
]);
// values: field 4 of a layer, each a Value with its float_value (field 2).
const VALUES = new Uint8Array(256 * 7);
for (let step = 0; step < 256; step++) {
  VALUES.set([0x22, 5, 0x15], step * 7);
  new DataView(VALUES.buffer).setFloat32(step * 7 + 3, step / STEPS, true);
}
// The look of the point being written: r0, r1, h0, h1, in steps.
const LOOK = new Uint8Array(4);

// The few bytes of a vector tile that hold one layer of points, written
// by hand: no object per point on the way.
class PointLayer {
  private bytes = new Uint8Array(4096);
  private length = 0;
  count = 0;

  /** A point, with the look that is in LOOK. */
  add(id: number, x: number, y: number): void {
    if (this.length + 40 > this.bytes.length) {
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
    // tags: field 2, the index of each key and of its value. A value's
    // index is its number of steps.
    b[n++] = 0x12;
    const tagsAt = n++;
    for (let key = 0; key < 4; key++) {
      b[n++] = key;
      v = LOOK[key]!;
      if (v > 0x7f) {
        b[n++] = v | 0x80;
        v = 1;
      }
      b[n++] = v;
    }
    b[tagsAt] = n - tagsAt - 1;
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
    // keys: field 3. Then the values, and the extent: field 5.
    const tail = [0x28, ...varint(EXTENT)];
    const body = head.length + this.length + KEYS.length + VALUES.length + tail.length;
    const size = varint(body);
    const out = new Uint8Array(1 + size.length + body);
    let n = 0;
    out[n++] = 0x1a;
    for (const part of [size, head, this.bytes.subarray(0, this.length), KEYS, VALUES, tail]) {
      out.set(part, n);
      n += part.length;
    }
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

// Twice the binary logarithm of a count or a ratio: 0 up to 1, 12 at most.
// As a count of kept points per block it says how crowded they are: 0 is
// one in 16 by 16 px, and 12 is 64 of them, one in every 2 by 2 px, which
// is all a thinned tile keeps. As a ratio of all points to kept ones it
// says how many each kept one stands for: 4 is four, and 12 is 64.
const FULL = 12;
const classOf = (v: number): number => (v <= 1 ? 0 : Math.min(FULL, 2 * Math.log2(v)));
// Kept points this crowded or more are a filled patch and not a few points.
const FILLED = 11;

// The kept points per block around a place of a tile, and the points per
// kept point there. Both are read between the centers of the four nearest
// blocks, so they don't change in squares. Blocks with nothing in them are
// left out of that: the points on the edge of a field are as crowded as the
// ones inside it, and with the empty ground beyond it counted in, a field
// had a frame of bigger points.
let crowd = 0;
let over = 0;
function around(blocks: Float64Array, tx: number, ty: number): void {
  const fx = Math.min(BLOCKS - 1, Math.max(0, (tx + BUFFER) / (1 << BLOCK_SHIFT) - 0.5));
  const fy = Math.min(BLOCKS - 1, Math.max(0, (ty + BUFFER) / (1 << BLOCK_SHIFT) - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  let all = 0;
  let kept = 0;
  let weight = 0;
  for (let corner = 0; corner < 4; corner++) {
    const x = Math.min(BLOCKS - 1, x0 + (corner & 1));
    const y = Math.min(BLOCKS - 1, y0 + (corner >> 1));
    const w = (corner & 1 ? fx - x0 : 1 - fx + x0) * (corner >> 1 ? fy - y0 : 1 - fy + y0);
    const k = blocks[BLOCKS2 + y * BLOCKS + x]!;
    if (k > 0) {
      all += w * blocks[y * BLOCKS + x]!;
      kept += w * k;
      weight += w;
    }
  }
  crowd = kept > 0 ? classOf(kept / weight) : 0;
  over = kept > 0 ? classOf(all / kept) : 0;
}

// The radius of a lone point: the size a finger can find once zoomed in.
const lone = (zoom: number): number =>
  zoom <= 5 ? 3 : zoom <= 9 ? 3 + (zoom - 5) / 8 : zoom >= 13 ? 5 : 3.5 + ((zoom - 9) * 3) / 8;

/**
 * A value by a class: `stops` are classes with the value at each, a line
 * from one to the next, and the first and the last value beyond them.
 */
function by(x: number, stops: number[]): number {
  let i = 2;
  while (i < stops.length - 2 && x > stops[i]!) i += 2;
  const t = (x - stops[i - 2]!) / (stops[i]! - stops[i - 2]!);
  return stops[i - 1]! + (stops[i + 1]! - stops[i - 1]!) * Math.min(1, Math.max(0, t));
}

// How a point looks, by the two classes around it.
//
// A point alone has the radius of a lone point and is solid. One that
// stands apart and for many others is a little bigger, half as big again for
// 64 of them: a town seen from far away is then more than one point, without
// a number on it. Points that still stand apart get smaller as they get
// closer, two thirds of a lone point at class 4 and dots of 1.2 px at class
// 8, where they are 4 px apart, and a little hazy. So the ink on a patch of
// the map grows slowly with the points on it: about a tenth of the color for
// one point per 16 by 16 px, a sixth for 4 to 16. From there on the dots
// touch, down to 1.05 px where a thinned tile has one in every 2 by 2 px,
// which covers most of the ground between them. There the haze carries the
// density: all of it where the tile shows every point there is, and less the
// more each one stands for. The map turns haze into opacity, more of it on
// the dark map than on the light one.
//
// The share of a lone point's radius that a point has, and what it has in
// px whatever a lone point is, both by how crowded it is.
const SHARE = [1, 1, 4, 0.67, 8, 0];
const DOT = [4, 0, 8, 1.2, FULL, 1.05];
const HAZE = [1, 0, 4, 0.1, 8, 0.5, FULL, 1];
// How much of the haze is left, by how many points each one stands for.
const LEFT = [0, 1, 8, 0.5, FULL, 0];
// At the end of a tile's zoom, the radius that covers the 4 by 4 px of a
// point that stood for four or more, and the dot of one that stood alone.
const COVER = [0, 1.2, 4, 2.1];
// With every point in the tile, points on top of each other add up by
// themselves, and need less haze for it.
const WHOLE = [1, 0, FULL, 0.6];

const steps = (v: number): number => Math.min(255, Math.round(v * STEPS));

/**
 * Fills LOOK for a place of a tile of zoom `z`: how its point looks at that
 * zoom, and at the next, where the tile is drawn at twice its size. There
 * the kept points are twice as far apart. Ones that each stood for four or
 * more are still all that the next tile will show, 2 by 2 px each, and
 * stand for a quarter of what they did. Ones that stood for fewer are less
 * crowded. So a tile at the end of its zoom looks like the tile that takes
 * over from it, and a dense patch neither pulses nor jumps on the way in.
 */
function look(z: number): void {
  const thinned = z < THIN_BELOW;
  const cover = by(over, COVER);
  for (let end = 0; end < 2; end++) {
    const radius = lone(z + end) * (thinned ? by(crowd, SHARE) * (1 + over / 24) : 1);
    LOOK[end] = steps(Math.max(radius + (thinned ? by(crowd, DOT) : 0), end * cover));
    LOOK[2 + end] = steps(thinned ? by(crowd, HAZE) * by(over, LEFT) : by(crowd, WHOLE));
    // What the two classes are at the next zoom.
    crowd -= Math.max(0, 4 - over);
    over = Math.max(0, over - 4);
  }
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
  // How many points each block of the tile being made has, then how many
  // of them were kept, and the kept points: id and place, until their
  // classes are known.
  private blocks = new Float64Array(2 * BLOCKS2);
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
            if (seen[cell] !== 0) {
              seen[cell] = 2;
              continue;
            }
            seen[cell] = 1;
          }
          blocks[BLOCKS2 + by * BLOCKS + bx]!++;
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
    const { kept, seen } = this;
    for (let k = 0; k < this.nKept; k += 3) {
      let tx = kept[k + 1]!;
      let ty = kept[k + 2]!;
      around(blocks, tx, ty);
      if (z < THIN_BELOW && crowd >= FILLED) {
        // In a filled patch, a point that stands for others too is drawn in
        // the middle of its 2 by 2 px: it is the square that is full, and
        // the place of one of its points says nothing. Left where they
        // were, a million points were a weave, because which point a square
        // keeps depends on the order they are looked at. Only where each
        // point stands for several was tried too, and then a field that is
        // just full was a patchwork of the two.
        const cx = Math.floor((tx + BUFFER) / CELL);
        const cy = Math.floor((ty + BUFFER) / CELL);
        if (seen[cy * CELLS + cx] === 2) {
          tx = cx * CELL - BUFFER + CELL / 2;
          ty = cy * CELL - BUFFER + CELL / 2;
        }
      }
      look(z);
      layer.add(kept[k]!, tx, ty);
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
