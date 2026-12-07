// GPX: a waypoint becomes a Point, a route a LineString, and a track a
// LineString, or a MultiLineString when it has several segments. Elevation
// is the third number of a position when every point of the feature has
// one. Name, description, type and the like become properties; the time of
// each track point is left out.

import type { Geometry } from 'geotini';
import { ImportError, textOf, type ImportContext } from '../context.ts';
import { children, parseXml, textOfChild, type Element } from './xml.ts';

const TEXTS = ['name', 'desc', 'cmt', 'type', 'sym', 'time', 'src', 'number'];

function propertiesOf(e: Element): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const key of TEXTS) {
    const value = textOfChild(e, key);
    if (value !== undefined) properties[key] = value;
  }
  return properties;
}

/** Reads the waypoints, routes and tracks of a GPX text into the builder. */
export function readGpxText(text: string, ctx: Pick<ImportContext, 'builder'>): void {
  let found = 0;
  let what = '';

  const point = (e: Element): number[] => {
    const lat = Number(e.attributes.lat);
    const lon = Number(e.attributes.lon);
    if (e.attributes.lat === undefined || e.attributes.lon === undefined) {
      throw new ImportError(`GPX, ${what}: a point has no lat or no lon.`);
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new ImportError(
        `GPX, ${what}: a point is at lat "${e.attributes.lat}", lon "${e.attributes.lon}", which are not numbers.`,
      );
    }
    const ele = textOfChild(e, 'ele');
    const z = ele === undefined ? NaN : Number(ele);
    return Number.isFinite(z) ? [lon, lat, z] : [lon, lat];
  };

  // Elevation stays only when every point has it: a line that is 3D here
  // and 2D there is something no encoder takes.
  const level = (lines: number[][][]): number[][][] =>
    lines.every((line) => line.every((p) => p.length === 3))
      ? lines
      : lines.map((line) => line.map((p) => [p[0] ?? 0, p[1] ?? 0]));

  parseXml(text, {
    open: (name) => name === 'wpt' || name === 'rte' || name === 'trk',
    element(e) {
      found++;
      const name = textOfChild(e, 'name');
      what = `${e.name === 'wpt' ? 'waypoint' : e.name === 'rte' ? 'route' : 'track'} ${found}${name ? ` ("${name}")` : ''}`;
      let geometry: Geometry;
      if (e.name === 'wpt') geometry = { type: 'Point', coordinates: point(e) };
      else if (e.name === 'rte') {
        const [line = []] = level([children(e, 'rtept').map(point)]);
        geometry = { type: 'LineString', coordinates: line };
      } else {
        const segments = level(children(e, 'trkseg').map((s) => children(s, 'trkpt').map(point)));
        const [only = []] = segments;
        geometry =
          segments.length === 1
            ? { type: 'LineString', coordinates: only }
            : { type: 'MultiLineString', coordinates: segments };
      }
      ctx.builder.add(geometry, propertiesOf(e));
    },
  });
  if (found === 0) throw new ImportError('This GPX has no waypoint, route or track in it.');
}

export async function readGpx(blob: Blob, ctx: ImportContext): Promise<void> {
  readGpxText(await textOf(blob), ctx);
}
