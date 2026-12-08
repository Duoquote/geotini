// Opens a file: finds out what it is and hands it to the reader for that
// format. GeoJSON and lists of strings are read by code that is always
// here; every other format's reader is a chunk of its own, fetched the
// first time a file of that format is opened.

import { ImportError, type ImportContext } from './context.ts';
import { READS, detect } from './detect.ts';
import { GeoJsonSink, Topology } from './geojson.ts';
import { parseHeader, readHeader } from './header.ts';
import { readGeoJson } from './scan.ts';
import { Refused, readList } from './list.ts';
import type { Root } from './types.ts';

export interface Opened {
  /** What the file was, in words. */
  format: string;
  root: Root;
}

const listRoot = (ctx: ImportContext): Root =>
  ctx.builder.count === 1 ? 'geometry' : 'geometries';

/** Reads a file or a blob into `ctx.builder`. */
export async function open(blob: Blob, name: string, ctx: ImportContext): Promise<Opened> {
  if (blob.size === 0) throw new ImportError('The file is empty.');
  const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
  const format = detect(head, name);
  switch (format) {
    case 'geojson':
      try {
        const sink = new GeoJsonSink(ctx.builder, ctx.note);
        const root = await readGeoJson(blob, ctx, sink);
        return { format: sink.lines ? 'newline-delimited GeoJSON' : 'GeoJSON', root };
      } catch (e) {
        if (!(e instanceof Topology)) throw e;
        const { readTopology } = await import('./formats/topojson.ts');
        readTopology(e.value, ctx);
        return { format: 'TopoJSON', root: 'collection' };
      }
    case 'list': {
      const text = await blob.text();
      // A .geotini file may say in its first line which coordinate system
      // its strings are in, and that each of them has a check.
      const decode = readHeader(text, ctx.note, ctx.decode);
      try {
        const format = await readList(text, decode ? { ...ctx, decode } : ctx);
        return { format, root: listRoot(ctx) };
      } catch (e) {
        // Any text of letters and digits looks like a list of strings. When
        // its very first one is refused, it probably isn't one, and the
        // decoder's reason alone would be a riddle. A file with the header
        // is a list of strings for sure.
        if (!(e instanceof Refused) || (e.problem.line ?? 1) > 1 || parseHeader(text)) throw e;
        throw new ImportError(
          `Can't tell what this is. Read as a geotini string, its start is refused${e.problem.code ? ` (${e.problem.code})` : ''}. The playground reads ${READS}.`,
        );
      }
    }
    case 'wkt': {
      const { readWkt } = await import('./formats/wkt.ts');
      await readWkt(blob, ctx);
      return { format: 'WKT', root: listRoot(ctx) };
    }
    case 'wkb': {
      const { readWkb } = await import('./formats/wkb.ts');
      await readWkb(blob, ctx);
      return { format: 'WKB', root: listRoot(ctx) };
    }
    case 'kml': {
      const { readKml } = await import('./formats/kml.ts');
      await readKml(blob, ctx);
      return { format: 'KML', root: 'collection' };
    }
    case 'gpx': {
      const { readGpx } = await import('./formats/gpx.ts');
      await readGpx(blob, ctx);
      return { format: 'GPX', root: 'collection' };
    }
    case 'csv': {
      const { readCsv } = await import('./formats/csv.ts');
      return { format: await readCsv(blob, ctx, name), root: 'collection' };
    }
    case 'flatgeobuf': {
      const { readFlatGeobuf } = await import('./formats/flatgeobuf.ts');
      await readFlatGeobuf(blob, ctx);
      return { format: 'FlatGeobuf', root: 'collection' };
    }
    case 'zip': {
      const { readZip } = await import('./formats/zip.ts');
      return { format: await readZip(blob, ctx), root: 'collection' };
    }
    case 'shapefile': {
      const { readShapefile } = await import('./formats/shapefile.ts');
      await readShapefile({ ...ctx.parts, shp: blob }, ctx);
      if (!ctx.parts?.dbf) {
        ctx.note(
          'This is a .shp without its .dbf, so the features have no attributes. Drop the files together, or as one zip, to get them.',
        );
      }
      return { format: 'Shapefile', root: 'collection' };
    }
    default:
      throw new ImportError(`Can't tell what this is. The playground reads ${READS}.`);
  }
}
