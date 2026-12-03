// What the warehouse UDFs call: the geotini codec behind a small API that
// takes and gives what SQL hands a JavaScript UDF (strings and numbers, and
// null for NULL). build.mjs bundles it with the fast codec or the
// reference one ('geotini-codec' below) into one script that sets the global
// `geotini`, and writes the SQL around it.
//
// The decoder's options are fixed at build time (GEOTINI_CHECKSUM,
// GEOTINI_MAX_LENGTH and GEOTINI_MAX_POSITIONS, from build.mjs's flags), the
// way a database function is created once and called with the same
// settings. The encoder always writes the canonical string, so the same
// geometry is the same text in every table, warehouse and language.
import { encode as enc, decode as dec, canonical as canon, GeotiniError } from 'geotini-codec';
import { sphereGeometry } from '../../src/js/src/geoindex.js';

/* global GEOTINI_CHECKSUM, GEOTINI_MAX_LENGTH, GEOTINI_MAX_POSITIONS */
const READ = { checksum: GEOTINI_CHECKSUM, maxLength: GEOTINI_MAX_LENGTH, maxPositions: GEOTINI_MAX_POSITIONS };

// SQL shows an error's message only, so the code goes into it.
function run(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof GeotiniError) throw new Error(`geotini ${e.code}: ${e.message}`);
    throw e;
  }
}
const none = (v) => v === null || v === undefined;
const opts = (precision) => ({ precision: none(precision) ? undefined : precision, favor: 'size' });
const parse = (geojson) => (typeof geojson === 'string' ? JSON.parse(geojson) : geojson);

/** The GeoJSON text of a string, Z and M included. */
export function decode(s) {
  return none(s) ? null : run(() => JSON.stringify(dec(s, READ)));
}

/**
 * The GeoJSON text a GEOGRAPHY is made from: 2D, open rings closed, a
 * position repeated in a row left out, and empty parts dropped. null for a
 * geometry with no positions.
 */
export function geography(s) {
  if (none(s)) return null;
  return run(() => {
    const g = sphereGeometry(dec(s, READ));
    return g && JSON.stringify(g);
  });
}

/** The canonical string for GeoJSON (text, or an object) at a precision, 5 when it's null. */
export function encode(geojson, precision) {
  if (none(geojson)) return null;
  return run(() => enc(parse(geojson), opts(precision)));
}

/** The canonical string for a string at a precision, 5 when it's null, without a check. */
export function canonical(s, precision) {
  return none(s) ? null : run(() => canon(s, { ...READ, to: { precision: none(precision) ? undefined : precision } }));
}

/** The error code a string is refused with, or null when it decodes. */
export function error(s) {
  if (none(s)) return null;
  try {
    dec(s, READ);
    return null;
  } catch (e) {
    if (e instanceof GeotiniError) return e.code;
    throw e;
  }
}
