// Zip archives: a zipped Shapefile, or a KMZ, which is a zipped KML. The
// directory at the end of the archive says where each file is, and the
// browser's own DecompressionStream inflates the ones that are needed, so
// there is no unzip library here and the rest of the archive is never read.

import { ImportError, type ImportContext } from '../context.ts';

export interface ZipEntry {
  name: string;
  /** 0 for stored, 8 for deflate. */
  method: number;
  compressed: number;
  size: number;
  /** Where the entry's local header starts. */
  offset: number;
}

/** The files in a zip archive. */
export async function listZip(blob: Blob): Promise<ZipEntry[]> {
  // The end record is the last thing in the file, after a comment of at
  // most 65,535 bytes.
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ImportError('This is not a zip archive, or its end is missing.');
  const total = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const offset = tail.getUint32(end + 16, true);
  if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ImportError(
      'This is a Zip64 archive, which this does not read. Zip the files again without it.',
    );
  }
  const directory = new DataView(await blob.slice(offset, offset + size).arrayBuffer());
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let k = 0; k < total && at + 46 <= directory.byteLength; k++) {
    if (directory.getUint32(at, true) !== 0x02014b50) break;
    const flags = directory.getUint16(at + 8, true);
    const nameLength = directory.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength));
    if ((flags & 1) !== 0) throw new ImportError(`The zip is encrypted (${name}).`);
    entries.push({
      name,
      method: directory.getUint16(at + 10, true),
      compressed: directory.getUint32(at + 20, true),
      size: directory.getUint32(at + 24, true),
      offset: directory.getUint32(at + 42, true),
    });
    at += 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
  }
  return entries;
}

/** One file of a zip archive, inflated. */
export async function readEntry(blob: Blob, entry: ZipEntry): Promise<Blob> {
  const local = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
  if (local.byteLength < 30 || local.getUint32(0, true) !== 0x04034b50) {
    throw new ImportError(`The zip is damaged at ${entry.name}.`);
  }
  const start = entry.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressed);
  if (entry.method === 0) return data;
  if (entry.method !== 8) {
    throw new ImportError(
      `${entry.name} is compressed in a way this does not read (method ${entry.method}).`,
    );
  }
  try {
    return await new Response(
      data.stream().pipeThrough(new DecompressionStream('deflate-raw')),
    ).blob();
  } catch {
    throw new ImportError(`${entry.name} could not be unzipped. The archive is damaged.`);
  }
}

const base = (name: string): string => name.slice(name.lastIndexOf('/') + 1);
const stem = (name: string): string => name.slice(0, name.lastIndexOf('.')).toLowerCase();

/** Reads the Shapefile or the KML in a zip. Returns what it was, in words. */
export async function readZip(blob: Blob, ctx: ImportContext): Promise<string> {
  // macOS adds a folder of its own with a shadow of every file.
  const entries = (await listZip(blob)).filter(
    (e) =>
      !e.name.startsWith('__MACOSX/') && !base(e.name).startsWith('.') && !e.name.endsWith('/'),
  );
  const named = (pattern: RegExp): ZipEntry[] => entries.filter((e) => pattern.test(e.name));
  const shapes = named(/\.shp$/i);
  const [shp] = shapes;
  if (shp) {
    const part = async (extension: string): Promise<Blob | undefined> => {
      const entry = entries.find((e) => e.name.toLowerCase() === `${stem(shp.name)}.${extension}`);
      return entry ? readEntry(blob, entry) : undefined;
    };
    const { readShapefile } = await import('./shapefile.ts');
    const parts: Parameters<typeof readShapefile>[0] = { shp: await readEntry(blob, shp) };
    for (const extension of ['dbf', 'prj', 'cpg'] as const) {
      const found = await part(extension);
      if (found) parts[extension] = found;
    }
    await readShapefile(parts, ctx);
    if (shapes.length > 1) {
      ctx.note(
        `The zip has ${shapes.length} Shapefiles. This is ${base(shp.name)}; the others are ${shapes
          .slice(1, 6)
          .map((e) => base(e.name))
          .join(', ')}${shapes.length > 6 ? ' and more' : ''}.`,
      );
    }
    return 'zipped Shapefile';
  }
  const [kml] = named(/\.kml$/i);
  if (kml) {
    const { readKml } = await import('./kml.ts');
    await readKml(await readEntry(blob, kml), ctx);
    return 'KMZ';
  }
  const names = entries.slice(0, 8).map((e) => base(e.name));
  throw new ImportError(
    `The zip has no .shp and no .kml in it. ${entries.length === 0 ? 'It is empty.' : `It has: ${names.join(', ')}${entries.length > 8 ? ' and more' : ''}.`}`,
  );
}
