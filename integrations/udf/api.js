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
import {
  encode as enc, decode as dec, canonical as canon, GeotiniError,
  encodeValue as encV, decodeValue as decV, canonicalValue as canonV, toValue as toV, fromValue as fromV,
} from 'geotini-codec';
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

// The binary form (SPEC.md section 23). BigQuery hands a JavaScript UDF a
// BYTES value as base64 text and takes base64 text back for one; Snowflake
// hands a BINARY as a Uint8Array and takes one back. So a value comes in as
// either, and the functions give a Uint8Array, which the BigQuery SQL turns
// into base64 with base64() below. The UDF environments have no atob or
// Buffer, so the conversion is written out.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const UNB64 = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) UNB64[B64.charCodeAt(i)] = i;

function fromBase64(s) {
  let n = s.length;
  while (n > 0 && s.charCodeAt(n - 1) === 61) n--;
  if (n % 4 === 1 || s.length - n > 2) throw new Error('geotini: BYTES that are not base64');
  const out = new Uint8Array((n * 3) >> 2);
  let acc = 0, bits = 0, j = 0;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i), v = c < 128 ? UNB64[c] : -1;
    if (v < 0) throw new Error('geotini: BYTES that are not base64');
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (acc >> bits) & 255;
    }
  }
  return out;
}

/** A Uint8Array as base64 text, how BigQuery takes BYTES back; null stays null. */
export function base64(b) {
  if (none(b)) return null;
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return s;
}

const bytes = (b) => (typeof b === 'string' ? fromBase64(b) : b);

/** The GeoJSON text of a binary value, Z and M included. */
export function decodeValue(b) {
  return none(b) ? null : run(() => JSON.stringify(decV(bytes(b), READ)));
}

/** geography() for a binary value. */
export function geographyValue(b) {
  if (none(b)) return null;
  return run(() => {
    const g = sphereGeometry(decV(bytes(b), READ));
    return g && JSON.stringify(g);
  });
}

/** The canonical binary value for GeoJSON (text, or an object) at a precision, 5 when it's null. */
export function encodeValue(geojson, precision) {
  if (none(geojson)) return null;
  return run(() => encV(parse(geojson), opts(precision)));
}

/** The canonical binary value for a binary value at a precision, 5 when it's null, without a check. */
export function canonicalValue(b, precision) {
  return none(b) ? null : run(() => canonV(bytes(b), { ...READ, to: { precision: none(precision) ? undefined : precision } }));
}

/** The binary value of a string. */
export function toValue(s) {
  return none(s) ? null : run(() => toV(s, READ));
}

/** The string of a binary value. */
export function fromValue(b) {
  return none(b) ? null : run(() => fromV(bytes(b), READ));
}

/** The error code a binary value is refused with, or null when it decodes. */
export function errorValue(b) {
  if (none(b)) return null;
  const v = bytes(b);
  try {
    decV(v, READ);
    return null;
  } catch (e) {
    if (e instanceof GeotiniError) return e.code;
    throw e;
  }
}
