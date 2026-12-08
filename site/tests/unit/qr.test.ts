// The QR encoder, read back by another decoder: jsQR, which shares no code
// with it. A code that jsQR reads to the same text has its version, its
// level, its blocks, its error correction, its mask and its format bits
// right, since any of them wrong leaves nothing to read.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import jsQR from 'jsqr';
import { QR_BYTES } from '../../src/share/link.ts';
import { LEVELS, QUIET, capacity, qr, qrPath, qrSvg, type Qr } from '../../src/share/qr.ts';

// The package is CommonJS with a default export: Node gives the function, or
// the module with it, by how the types and the runtime read it.
const read = typeof jsQR === 'function' ? jsQR : (jsQR as { default: typeof jsQR }).default;

/** A code as the pixels of a picture, `scale` to a module, with its quiet zone. */
function pixels(code: Qr, scale: number): { data: Uint8ClampedArray; side: number } {
  const side = (code.size + QUIET * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.modules[y * code.size + x]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const at = (((y + QUIET) * scale + dy) * side + (x + QUIET) * scale + dx) * 4;
          data[at] = data[at + 1] = data[at + 2] = 0;
        }
      }
    }
  }
  return { data, side };
}

// jsQR 1.4.0 has the fourth alignment pattern of version 23 at 74, and the
// standard has it at 78 (its table E.1: 6, 30, 54, 78, 102). So it takes
// modules of the data for a pattern and modules of a pattern for data. The
// higher levels correct that and level L doesn't: it reads no version 23
// code at L, ours or anybody's. For that one version the test reads with a
// copy of jsQR that has the number put right, and a test below holds the
// positions against the standard's by themselves.
const WRONG = '[6, 30, 54, 74, 102]';
const source = readFileSync(createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js'), 'utf8');
const mended = { exports: {} as { default?: typeof read } };
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const load = new Function('module', 'exports', source.replace(WRONG, '[6, 30, 54, 78, 102]')) as (
  module: typeof mended,
  exports: (typeof mended)['exports'],
) => void;
load(mended, mended.exports);

function decoded(code: Qr, scale = 3): string | null {
  const { data, side } = pixels(code, scale);
  const reader = code.version === 23 && source.includes(WRONG) ? mended.exports.default : read;
  assert.ok(reader);
  return reader(data, side, side)?.data ?? null;
}

// A link the way the playground writes it, of a given length.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function link(length: number): string {
  let text = 'https://duoquote.github.io/geotini/#g=';
  for (let i = 0; text.length < length; i++) {
    text += i % 61 === 60 ? '.' : ALPHABET[(i * 37 + (i >> 3)) % 64]!;
  }
  return text.slice(0, length);
}

test('a short link is a small code, and reads back', () => {
  const text = 'https://duoquote.github.io/geotini/#g=U6-EgwypdYOSOLEubRTJXU';
  const code = qr(text);
  assert.ok(code);
  // 60 bytes: version 4, which holds 78 at level L and 62 at M. 33 modules a side.
  assert.equal(code.version, 4);
  assert.equal(code.size, 33);
  assert.equal(code.level, 'M');
  assert.equal(decoded(code), text);
});

test('the level goes up while the version stays', () => {
  // Version 2 holds 32 bytes at L, 26 at M, 20 at Q and 14 at H.
  const code = qr('https://example.org/');
  assert.ok(code);
  assert.equal(code.version, 2);
  assert.equal(code.level, 'Q');
  assert.equal(decoded(code), 'https://example.org/');
  assert.equal(qr('https://example.org/x')?.level, 'M');
  // Version 1 holds 17, 14, 11 and 7.
  assert.equal(qr('hello world')?.level, 'Q');
  assert.equal(qr('hello')?.level, 'H');
  assert.equal(qr('hello', 0)?.version, 1);
});

test('every version reads back, at the edge of what it holds and at each level', () => {
  let version = 0;
  const seen = new Set<string>();
  for (let length = 10; length <= QR_BYTES;) {
    const text = link(length);
    const code = qr(text);
    assert.ok(code, `${length} bytes`);
    assert.ok(code.version >= version);
    version = code.version;
    seen.add(`${code.version}${code.level}`);
    assert.equal(decoded(code, code.version > 30 ? 2 : 3), text, `version ${code.version}`);
    // Small steps where the versions are small, so that none is skipped.
    length += length < 300 ? 7 : length < 1200 ? 41 : 97;
  }
  assert.equal(version, 40);
  for (let v = 1; v <= 40; v++) {
    assert.ok([...seen].some((key) => key.startsWith(String(v)) && /^\d+[LMQH]$/.test(key)), `version ${v}`); // prettier-ignore
  }
  // The lower three levels each came up. H is in the test after this one.
  for (const level of 'LMQ')
    assert.ok(
      [...seen].some((key) => key.endsWith(level)),
      level,
    );
});

test('each level reads back when it is asked for', () => {
  const text = link(300);
  let size = 0;
  LEVELS.forEach((level, index) => {
    const code = qr(text, index);
    assert.ok(code);
    // More correction takes more modules.
    assert.ok(code.size >= size);
    size = code.size;
    assert.ok(LEVELS.indexOf(code.level) >= index);
    assert.equal(decoded(code), text, level);
  });
});

test('the most a code holds is 2,953 bytes, and one more is none', () => {
  assert.equal(capacity(), QR_BYTES);
  assert.equal(capacity(1), 2331);
  assert.equal(capacity(2), 1663);
  assert.equal(capacity(3), 1273);
  const most = qr(link(QR_BYTES));
  assert.ok(most);
  assert.equal(most.version, 40);
  assert.equal(most.size, 177);
  assert.equal(most.level, 'L');
  assert.equal(decoded(most, 2), link(QR_BYTES));
  assert.equal(qr(link(QR_BYTES + 1)), null);
  // Bytes, not characters.
  assert.equal(qr('é'.repeat(1476))?.version, 40);
  assert.equal(qr('é'.repeat(1477)), null);
});

test('the capacities of the standard, for a few versions', () => {
  // Bytes in byte mode at L, M, Q and H, from the standard's table 7.
  const table: Record<number, number[]> = {
    1: [17, 14, 11, 7],
    2: [32, 26, 20, 14],
    7: [154, 122, 86, 64],
    10: [271, 213, 151, 119],
    20: [858, 666, 482, 382],
    27: [1465, 1125, 805, 625],
    40: [2953, 2331, 1663, 1273],
  };
  for (const [version, sizes] of Object.entries(table)) {
    sizes.forEach((bytes, level) => {
      assert.equal(qr('x'.repeat(bytes), level)?.version, Number(version), `${version} ${level}`);
      if (Number(version) < 40) {
        assert.equal(qr('x'.repeat(bytes + 1), level)?.version, Number(version) + 1);
      }
    });
  }
});

test('the alignment patterns of version 23 are where the standard has them', () => {
  // What jsQR as it is can't check (see WRONG). A pattern is five modules
  // across: dark, a light ring, a dark middle.
  const code = qr(link(1050), 0);
  assert.ok(code);
  assert.equal(code.version, 23);
  assert.equal(code.level, 'L');
  const at = (x: number, y: number): number => code.modules[y * code.size + x]!;
  const centers = [6, 30, 54, 78, 102];
  for (const cx of centers) {
    for (const cy of centers) {
      // Three corners have a finder pattern and no alignment pattern.
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === 102) || (cx === 102 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          assert.equal(at(cx + dx, cy + dy), ring === 1 ? 0 : 1, `${cx}, ${cy}`);
        }
      }
    }
  }
});

test('the path of the picture has every dark module, inside the quiet zone', () => {
  const code = qr('https://duoquote.github.io/geotini/#g=DZqSC6hPP');
  assert.ok(code);
  const dark = new Set<string>();
  for (const [, x, y, w] of qrPath(code).matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let i = 0; i < Number(w); i++) dark.add(`${Number(x) + i},${y}`);
  }
  let count = 0;
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.modules[y * code.size + x]) continue;
      count++;
      assert.ok(dark.has(`${x + QUIET},${y + QUIET}`));
    }
  }
  assert.equal(dark.size, count);
  const svg = qrSvg(code);
  const side = code.size + QUIET * 2;
  assert.ok(
    svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}"`),
  );
});
