// A very small test harness that runs the same on Node, Bun and Deno, like
// polytini's. test/run.js imports every test/*.test.js file and runs what
// they register.
//   import { test, exact, ok, refused } from './lib.js';
export const tests = [];
export const test = (name, fn) => tests.push({ name, fn });

export class AssertionError extends Error {}

const show = (v) => {
  try {
    const s = JSON.stringify(v, (k, x) => (Object.is(x, -0) ? '-0' : x));
    return s && s.length > 200 ? s.slice(0, 200) + '...' : s;
  } catch {
    return String(v);
  }
};

export function ok(cond, message = 'expected true') {
  if (!cond) throw new AssertionError(message);
}

/** Path to the first difference, or '' when a and b are the same. Numbers compare by Object.is, so -0 and 0 differ. */
export function diff(a, b, path = '') {
  if (typeof a === 'number' || typeof b === 'number') return Object.is(a, b) ? '' : `${path}: ${show(a)} !== ${show(b)}`;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return `${path}: ${show(a)} vs ${show(b)}`;
    if (a.length !== b.length) return `${path}: length ${a.length} !== ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = diff(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return '';
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.join() !== kb.join()) return `${path}: keys ${ka} !== ${kb}`;
    for (const k of ka) {
      const d = diff(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return '';
  }
  return a === b ? '' : `${path}: ${show(a)} !== ${show(b)}`;
}

/** Deep equality with Object.is on every number. */
export function exact(actual, expected, message = '') {
  const d = diff(actual, expected);
  if (d) throw new AssertionError(`${message ? message + ' ' : ''}${d}`);
}

/** Expects fn to throw; returns the error. */
export function throws(fn, check, message = '') {
  try {
    fn();
  } catch (e) {
    if (check && !check(e)) throw new AssertionError(`${message}: wrong error ${e?.name} ${e?.code} ${e?.message}`);
    return e;
  }
  throw new AssertionError(`${message}: expected a throw`);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** A bit string like '0010 00 1' as base64url, zero-padded to whole characters. */
export function bitsToB64(bitStr) {
  const s = bitStr.replace(/[^01]/g, '');
  let out = '';
  for (let i = 0; i < s.length; i += 6) {
    let v = 0;
    for (let b = 0; b < 6; b++) v = (v << 1) | (s[i + b] === '1' ? 1 : 0);
    out += ALPHABET[v];
  }
  return out;
}

/** Seeded random numbers (mulberry32), so every run sees the same inputs. */
export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
