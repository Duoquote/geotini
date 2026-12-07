// A geometry as the drawing tools can hold it, and back.
//
// terra-draw edits a Point, a LineString or a Polygon of one ring, in two
// dimensions, with a limited number of decimals. A document has the seven
// GeoJSON types, holes, Z and M, and whatever decimals it came with. So a
// geometry is taken apart into its leaves, each a point, a line or one
// ring, and a leaf that was edited is put back in its place. A position
// the edit didn't move keeps the numbers it had, all of them.
//
// Nothing here knows the map: the unit tests run it in Node.

export type Position = number[];

export interface Geometry {
  type: string;
  coordinates?: unknown;
  geometries?: Geometry[];
}

export interface Leaf {
  /** Where the leaf is in its geometry: the indices of member, part and ring that lead to it. */
  path: number[];
  /** What it is drawn as. A ring of a polygon is a Polygon of that one ring. */
  type: 'Point' | 'LineString' | 'Polygon';
  /** Its positions as the document has them: one for a Point, a ring's for a Polygon. */
  positions: Position[];
  /** True for a ring that isn't the first of its polygon. */
  hole: boolean;
}

/** The decimals the drawing tools work at: about a centimetre. */
export const DECIMALS = 7;
const SCALE = 10 ** DECIMALS;

const round = (v: number): number => Math.round(v * SCALE) / SCALE;

/** The points, lines and rings of a geometry, in the order they are in it. */
export function leaves(g: Geometry | null, path: number[] = []): Leaf[] {
  if (!g) return [];
  const c = g.coordinates;
  switch (g.type) {
    case 'Point':
      return (c as Position).length < 2
        ? []
        : [{ path, type: 'Point', positions: [c as Position], hole: false }];
    case 'MultiPoint':
      return (c as Position[]).map((p, i) => ({
        path: [...path, i],
        type: 'Point',
        positions: [p],
        hole: false,
      }));
    case 'LineString':
      return [{ path, type: 'LineString', positions: c as Position[], hole: false }];
    case 'MultiLineString':
      return (c as Position[][]).map((line, i) => ({
        path: [...path, i],
        type: 'LineString',
        positions: line,
        hole: false,
      }));
    case 'Polygon':
      return (c as Position[][]).map((ring, i) => ({
        path: [...path, i],
        type: 'Polygon',
        positions: ring,
        hole: i > 0,
      }));
    case 'MultiPolygon':
      return (c as Position[][][]).flatMap((rings, p) =>
        rings.map((ring, i): Leaf => ({
          path: [...path, p, i],
          type: 'Polygon',
          positions: ring,
          hole: i > 0,
        })),
      );
    case 'GeometryCollection':
      return (g.geometries ?? []).flatMap((member, i) => leaves(member, [...path, i]));
    default:
      return [];
  }
}

/** The geometry with the leaf at `path` given other positions. Nothing of `g` is changed. */
export function withLeaf(g: Geometry, path: number[], positions: Position[]): Geometry {
  if (g.type === 'GeometryCollection') {
    const [i = 0, ...rest] = path;
    return {
      type: g.type,
      geometries: (g.geometries ?? []).map((m, k) => (k === i ? withLeaf(m, rest, positions) : m)),
    };
  }
  if (g.type === 'Point') return { type: g.type, coordinates: positions[0] };
  if (path.length === 0) return { type: g.type, coordinates: positions };
  const put = (list: unknown[], at: number[]): unknown[] => {
    const [i = 0, ...rest] = at;
    return list.map((item, k) =>
      k !== i
        ? item
        : rest.length > 0
          ? put(item as unknown[], rest)
          : g.type === 'MultiPoint'
            ? positions[0]
            : positions,
    );
  };
  return { type: g.type, coordinates: put(g.coordinates as unknown[], path) };
}

/**
 * The geometry with one more ring in the polygon that the leaf at `path`
 * is a ring of. Null when that leaf isn't a ring.
 */
export function withRing(g: Geometry, path: number[], ring: Position[]): Geometry | null {
  if (g.type === 'GeometryCollection') {
    const [i = 0, ...rest] = path;
    const member = g.geometries?.[i];
    const next = member ? withRing(member, rest, ring) : null;
    if (!next) return null;
    return { type: g.type, geometries: (g.geometries ?? []).map((m, k) => (k === i ? next : m)) };
  }
  if (g.type === 'Polygon') {
    return { type: g.type, coordinates: [...(g.coordinates as Position[][]), ring] };
  }
  if (g.type === 'MultiPolygon') {
    const at = path[0] ?? 0;
    return {
      type: g.type,
      coordinates: (g.coordinates as Position[][][]).map((rings, k) =>
        k === at ? [...rings, ring] : rings,
      ),
    };
  }
  return null;
}

/** The positions in two dimensions at the decimals the tools work at. */
export const flat = (positions: Position[]): [number, number][] =>
  positions.map((p) => [round(p[0] ?? NaN), round(p[1] ?? NaN)]);

/**
 * Why a leaf can't be given to the drawing tools, or null when it can.
 * They take longitudes and latitudes that are on the globe, lines of two
 * positions or more and closed rings of four or more.
 */
export function unfit(leaf: Leaf): string | null {
  const points = flat(leaf.positions);
  for (const [x, y] of points) {
    if (!(x >= -180 && x <= 180 && y >= -90 && y <= 90)) {
      return 'It has coordinates outside -180 to 180 or -90 to 90.';
    }
  }
  if (leaf.type === 'LineString' && points.length < 2) return 'It has a line of one position.';
  if (leaf.type === 'Polygon') {
    const first = points[0];
    const last = points[points.length - 1];
    if (points.length < 4 || first?.[0] !== last?.[0] || first?.[1] !== last?.[1]) {
      return "It has a ring that isn't closed, or has fewer than four positions.";
    }
  }
  return null;
}

const same = (a: [number, number] | undefined, b: [number, number] | undefined): boolean =>
  a !== undefined && a[0] === b?.[0] && a[1] === b[1];

/**
 * The positions of a leaf after an edit. `before` is what the document
 * had, `given` what the tools were given for it (`flat(before)`) and `after`
 * what they hold now. A position that is where it was keeps every number it
 * had. One that moved keeps its Z and M. One that is new, a midpoint that
 * was pulled out, gets the mean of its neighbours' Z and M.
 */
export function restore(
  before: Position[],
  given: [number, number][],
  after: [number, number][],
): Position[] {
  const moved = (i: number, to: [number, number]): Position => [
    to[0],
    to[1],
    ...(before[i] ?? []).slice(2),
  ];
  if (after.length === given.length) {
    return after.map((p, i) => (same(p, given[i]) ? before[i]! : moved(i, p)));
  }
  // Positions were put in or taken out. Each one that is where one was
  // before is that one, in order, and the rest are new.
  const where = new Map<string, number[]>();
  given.forEach((p, i) => {
    const key = `${p[0]},${p[1]}`;
    const list = where.get(key);
    if (list) list.push(i);
    else where.set(key, [i]);
  });
  const from = after.map((p) => {
    const list = where.get(`${p[0]},${p[1]}`);
    if (!list) return -1;
    // A ring's first position is also its last: the last one of several
    // stays for whoever asks again.
    return list.length > 1 ? list.shift()! : list[0]!;
  });
  const known = (i: number, step: 1 | -1): Position | undefined => {
    for (let k = i + step; k >= 0 && k < from.length; k += step) {
      if (from[k]! >= 0) return before[from[k]!];
    }
    return undefined;
  };
  return after.map((p, i) => {
    if (from[i]! >= 0) return before[from[i]!]!;
    const left = known(i, -1);
    const right = known(i, 1);
    const extra: number[] = [];
    for (let k = 2; k < Math.max(left?.length ?? 0, right?.length ?? 0); k++) {
      const a = left?.[k];
      const b = right?.[k];
      if (a === undefined && b === undefined) break;
      extra.push(((a ?? b ?? 0) + (b ?? a ?? 0)) / 2);
    }
    return [p[0], p[1], ...extra];
  });
}

const RAD = Math.PI / 180;
const mercY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const unmercY = (y: number): number => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

/**
 * Positions moved the way `from` moved to `to`, on the map: the same
 * distance on the screen, which is what dragging a feature does.
 */
export function shifted(
  positions: Position[],
  from: [number, number],
  to: [number, number],
): Position[] {
  const dx = to[0] - from[0];
  const dy = mercY(to[1]) - mercY(from[1]);
  return positions.map((p) => [
    round((p[0] ?? 0) + dx),
    round(unmercY(mercY(p[1] ?? 0) + dy)),
    ...p.slice(2),
  ]);
}

/**
 * A line or a ring without the position at `index`. Null when it would be
 * left with too few: a line needs two and a ring three and its closing one.
 */
export function without(leaf: Leaf, index: number): Position[] | null {
  const p = leaf.positions;
  if (leaf.type === 'LineString') {
    return p.length <= 2 ? null : p.filter((_, i) => i !== index);
  }
  if (leaf.type !== 'Polygon' || p.length <= 4) return null;
  // A ring's first position is also its last.
  const open = p.slice(0, -1).filter((_, i) => i !== index % (p.length - 1));
  return [...open, open[0]!];
}

/** Twice the area of a ring, positive when it runs counterclockwise. */
function area2(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    sum += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!;
  }
  return sum;
}

/** A ring the way a hole runs, clockwise (RFC 7946, section 3.1.6). */
export const asHole = (ring: Position[]): Position[] =>
  area2(ring) > 0 ? [...ring].reverse() : ring;

/** Whether a position is inside a ring. */
export function inside(p: Position, ring: Position[]): boolean {
  const [x = 0, y = 0] = p;
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi = 0, yi = 0] = ring[i]!;
    const [xj = 0, yj = 0] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}
