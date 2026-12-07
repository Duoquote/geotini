// KML: each Placemark becomes a feature. Its Point, LineString, LinearRing,
// Polygon, MultiGeometry or gx:Track is the geometry; its name, description
// and extended data are the properties. Styles, overlays and network links
// are left out.

import type { Geometry } from 'geotini';
import { ImportError, textOf, type ImportContext } from '../context.ts';
import { ModelError } from '../model.ts';
import { child, children, parseXml, textOfChild, type Element } from './xml.ts';

class Bad extends Error {}

function tuples(text: string): number[][] {
  const out: number[][] = [];
  for (const tuple of text.split(/\s+/)) {
    if (tuple === '') continue;
    const p = tuple.split(',').map(Number);
    if (p.length < 2 || p.length > 3 || p.some((v) => !Number.isFinite(v))) {
      throw new Bad(`"${tuple.slice(0, 40)}" is not a longitude,latitude pair`);
    }
    out.push(p);
  }
  return out;
}

const coordinates = (e: Element): number[][] => tuples(child(e, 'coordinates')?.text ?? '');

function ring(boundary: Element): number[][] {
  const linear = child(boundary, 'LinearRing');
  return linear ? coordinates(linear) : [];
}

function geometryOf(e: Element): Geometry | null {
  switch (e.name) {
    case 'Point': {
      const [p] = coordinates(e);
      return { type: 'Point', coordinates: p ?? [] };
    }
    case 'LineString':
    case 'LinearRing':
      return { type: 'LineString', coordinates: coordinates(e) };
    case 'Polygon': {
      const outer = child(e, 'outerBoundaryIs');
      const rings = outer ? [ring(outer)] : [];
      for (const inner of children(e, 'innerBoundaryIs')) rings.push(ring(inner));
      return { type: 'Polygon', coordinates: rings };
    }
    case 'MultiGeometry':
    case 'MultiTrack': {
      const members = e.children.map(geometryOf).filter((g): g is Geometry => g !== null);
      const [only] = members;
      return members.length === 1 && only
        ? only
        : { type: 'GeometryCollection', geometries: members };
    }
    case 'Track': {
      // gx:Track has one <gx:coord> per point: longitude, latitude and
      // altitude with spaces between them.
      const line = children(e, 'coord').map((c) => {
        const p = c.text.trim().split(/\s+/).map(Number);
        if (p.length < 2 || p.length > 3 || p.some((v) => !Number.isFinite(v))) {
          throw new Bad(`"${c.text.trim().slice(0, 40)}" is not a position`);
        }
        return p;
      });
      return { type: 'LineString', coordinates: line };
    }
    default:
      return null;
  }
}

function propertiesOf(placemark: Element): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const key of ['name', 'description', 'address', 'styleUrl']) {
    const value = textOfChild(placemark, key);
    if (value !== undefined) properties[key] = value;
  }
  const when = child(placemark, 'TimeStamp');
  const time = when && textOfChild(when, 'when');
  if (time) properties.timestamp = time;
  const span = child(placemark, 'TimeSpan');
  if (span) {
    const begin = textOfChild(span, 'begin');
    const end = textOfChild(span, 'end');
    if (begin) properties.begin = begin;
    if (end) properties.end = end;
  }
  const extended = child(placemark, 'ExtendedData');
  if (extended) {
    for (const data of children(extended, 'Data')) {
      const name = data.attributes.name;
      if (name) properties[name] = textOfChild(data, 'value') ?? '';
    }
    for (const schema of children(extended, 'SchemaData')) {
      for (const data of children(schema, 'SimpleData')) {
        const name = data.attributes.name;
        if (name) properties[name] = data.text.trim();
      }
    }
  }
  return properties;
}

/** Reads the Placemarks of a KML text into the builder. */
export function readKmlText(text: string, ctx: Pick<ImportContext, 'builder'>): void {
  let placemarks = 0;
  parseXml(text, {
    open: (name) => name === 'Placemark',
    element(placemark) {
      placemarks++;
      const properties = propertiesOf(placemark);
      try {
        let geometry: Geometry | null = null;
        for (const c of placemark.children) {
          geometry = geometryOf(c);
          if (geometry) break;
        }
        ctx.builder.add(geometry, properties);
      } catch (e) {
        if (!(e instanceof Bad) && !(e instanceof ModelError)) throw e;
        const name = typeof properties.name === 'string' ? ` ("${properties.name}")` : '';
        const what = e.message.endsWith('.') ? e.message : `${e.message}.`;
        throw new ImportError(`KML, Placemark ${placemarks}${name}: ${what}`);
      }
    },
  });
  if (placemarks === 0) throw new ImportError('This KML has no Placemark in it.');
}

export async function readKml(blob: Blob, ctx: ImportContext): Promise<void> {
  readKmlText(await textOf(blob), ctx);
}
