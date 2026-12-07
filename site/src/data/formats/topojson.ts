// TopoJSON: a topology stores each shared border once, as an arc, and its
// geometries name the arcs they are made of. Reading it means undoing that:
// decode the arcs (quantized and delta-encoded when there is a transform),
// then build each line and ring by putting its arcs end to end.

import type { Geometry } from 'geotini';
import { ImportError, count, type ImportContext } from '../context.ts';
import { ModelError } from '../model.ts';

interface TopoGeometry {
  type?: string | null;
  arcs?: unknown;
  coordinates?: unknown;
  geometries?: TopoGeometry[];
  properties?: unknown;
  id?: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Reads a parsed topology into the builder: every geometry of every object is a feature. */
export function readTopology(
  topology: Record<string, unknown>,
  ctx: Pick<ImportContext, 'builder' | 'note'>,
): void {
  if (!Array.isArray(topology.arcs) || !isRecord(topology.objects)) {
    throw new ImportError('This TopoJSON has no arcs or no objects.');
  }
  const transform = isRecord(topology.transform) ? topology.transform : null;
  const [sx = 1, sy = 1] = (transform?.scale as number[] | undefined) ?? [];
  const [tx = 0, ty = 0] = (transform?.translate as number[] | undefined) ?? [];

  // With a transform, each point of an arc is the step from the one
  // before it, in grid units.
  const arcs = (topology.arcs as number[][][]).map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map((p) => {
      const [px = 0, py = 0] = p;
      if (!transform) return [px, py];
      x += px;
      y += py;
      return [x * sx + tx, y * sy + ty];
    });
  });

  let where = '';
  const point = (p: unknown): number[] => {
    const [x, y] = p as number[];
    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new ImportError(`TopoJSON, ${where}: a point is not two numbers.`);
    }
    return transform ? [x * sx + tx, y * sy + ty] : [x, y];
  };
  const line = (indexes: unknown): number[][] => {
    if (!Array.isArray(indexes))
      throw new ImportError(`TopoJSON, ${where}: the arcs are not a list.`);
    const out: number[][] = [];
    for (const index of indexes as number[]) {
      // A negative index is the arc ~index walked backwards.
      const arc = arcs[index < 0 ? ~index : index];
      if (!arc) throw new ImportError(`TopoJSON, ${where}: there is no arc ${index}.`);
      const points = index < 0 ? [...arc].reverse() : arc;
      // The arc starts where the one before it ended.
      for (let k = out.length > 0 ? 1 : 0; k < points.length; k++) out.push(points[k] ?? []);
    }
    return out;
  };
  const lines = (list: unknown): number[][][] => {
    if (!Array.isArray(list)) throw new ImportError(`TopoJSON, ${where}: the arcs are not a list.`);
    return list.map(line);
  };

  const geometry = (g: TopoGeometry): Geometry | null => {
    switch (g.type) {
      case 'Point':
        return { type: 'Point', coordinates: point(g.coordinates) };
      case 'MultiPoint':
        return { type: 'MultiPoint', coordinates: (g.coordinates as unknown[]).map(point) };
      case 'LineString':
        return { type: 'LineString', coordinates: line(g.arcs) };
      case 'MultiLineString':
        return { type: 'MultiLineString', coordinates: lines(g.arcs) };
      case 'Polygon':
        return { type: 'Polygon', coordinates: lines(g.arcs) };
      case 'MultiPolygon':
        if (!Array.isArray(g.arcs))
          throw new ImportError(`TopoJSON, ${where}: the arcs are not a list.`);
        return { type: 'MultiPolygon', coordinates: g.arcs.map(lines) };
      case 'GeometryCollection':
        return {
          type: 'GeometryCollection',
          geometries: (g.geometries ?? []).map(geometry).filter((m): m is Geometry => m !== null),
        };
      case null:
      case undefined:
        return null;
      default:
        throw new ImportError(`TopoJSON, ${where}: "${g.type}" is not a geometry type.`);
    }
  };

  const names = Object.keys(topology.objects);
  for (const name of names) {
    const object = topology.objects[name] as TopoGeometry;
    // An object that is a collection is a layer: each of its geometries
    // is a feature of its own.
    const members =
      object.type === 'GeometryCollection' && Array.isArray(object.geometries)
        ? object.geometries
        : [object];
    members.forEach((member, i) => {
      where = `object "${name}", geometry ${i + 1}`;
      try {
        ctx.builder.add(geometry(member), member.properties, member.id);
      } catch (e) {
        if (e instanceof ModelError) throw new ImportError(`TopoJSON, ${where}: ${e.message}`);
        throw e;
      }
    });
  }
  if (names.length > 1) {
    ctx.note(
      `The topology has ${count(names.length, 'object')}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' and more' : ''}. Their geometries are all here, one after another.`,
    );
  }
}
