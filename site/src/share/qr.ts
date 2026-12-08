// A QR code for a link. Written here: the encoders on npm are 4 to 9 kB
// gzipped for modes, structured append and Kanji that a link never uses,
// and this is under 2 kB. It writes byte mode only, in versions 1 to 40,
// picks the smallest version the text fits at level L and then the highest
// level that still fits that version, and chooses the mask by the
// standard's penalty rules (ISO/IEC 18004). tests/unit/qr.test.ts reads
// every version back with another decoder.

/** The four levels of error correction, from the least to the most. */
export const LEVELS = ['L', 'M', 'Q', 'H'] as const;

export interface Qr {
  /** Modules along a side: 21 for version 1, 177 for version 40. */
  size: number;
  version: number;
  level: (typeof LEVELS)[number];
  /** Rows of `size` modules, 1 for dark. */
  modules: Uint8Array;
}

// Error correction codewords per block, and the number of blocks, by level
// and then by version (tables 9 and 13 to 22 of the standard). Index 0 of
// each row isn't a version.
const ECC = [
  [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
]; // prettier-ignore
const BLOCKS = [
  [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
]; // prettier-ignore

// The bits of a level in the format information: L, M, Q, H.
const FORMAT = [1, 0, 3, 2];

/** Modules that hold data and error correction, in bits. */
function rawBits(version: number): number {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    bits -= (25 * align - 10) * align - 55;
    if (version >= 7) bits -= 36;
  }
  return bits;
}

/** How many bytes of data a version holds at a level. */
const dataBytes = (version: number, level: number): number =>
  (rawBits(version) >> 3) - ECC[level]![version]! * BLOCKS[level]![version]!;

/** The most bytes of text a code holds at a level: 2,953 at L. */
export const capacity = (level = 0): number => dataBytes(40, level) - 3;

// Reed-Solomon over GF(2^8) with the polynomial x^8 + x^4 + x^3 + x^2 + 1.
function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function divisor(degree: number): Uint8Array {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = multiply(result[j]!, root) ^ (result[j + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  return result;
}

function remainder(data: Uint8Array, by: Uint8Array): Uint8Array {
  const result = new Uint8Array(by.length);
  for (const byte of data) {
    const factor = byte ^ result[0]!;
    result.copyWithin(0, 1);
    result[by.length - 1] = 0;
    for (let i = 0; i < by.length; i++) result[i]! ^= multiply(by[i]!, factor);
  }
  return result;
}

/** Where the alignment patterns of a version are, along either axis. */
function alignments(version: number, size: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const at = [6];
  for (let p = size - 7; at.length < count; p -= step) at.splice(1, 0, p);
  return at;
}

/** The penalty of a pattern, by the four rules of the standard. */
function penalty(m: Uint8Array, size: number): number {
  let score = 0;
  let dark = 0;
  for (let pass = 0; pass < 2; pass++) {
    // Rows, then columns.
    const at = pass === 0 ? (a: number, b: number) => m[a * size + b]! : (a: number, b: number) => m[b * size + a]!; // prettier-ignore
    for (let a = 0; a < size; a++) {
      let run = 1;
      let bits = at(a, 0);
      for (let b = 1; b < size; b++) {
        const v = at(a, b);
        if (v === at(a, b - 1)) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
        // The eleven modules that end here: a finder's 1:1:3:1:1 with four
        // light ones before it or after it.
        bits = ((bits << 1) | v) & 0x7ff;
        if (b >= 10 && (bits === 0x5d0 || bits === 0x05d)) score += 40;
      }
      if (run >= 5) score += run - 2;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = m[y * size + x]!;
      dark += v;
      if (x + 1 < size && y + 1 < size) {
        if (v === m[y * size + x + 1] && v === m[(y + 1) * size + x] && v === m[(y + 1) * size + x + 1]) score += 3; // prettier-ignore
      }
    }
  }
  const total = size * size;
  return score + (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/**
 * The QR code of a text, or null when it is longer than a code holds.
 * `least` is the lowest level it may have, as an index into LEVELS.
 */
export function qr(text: string, least = 0): Qr | null {
  const bytes = new TextEncoder().encode(text);
  // Four bits of mode, the count, the bytes.
  const need = (version: number): number => 4 + (version < 10 ? 8 : 16) + bytes.length * 8;
  let version = 1;
  while (version <= 40 && need(version) > dataBytes(version, least) * 8) version++;
  if (version > 40) return null;
  let level = least;
  while (level < 3 && need(version) <= dataBytes(version, level + 1) * 8) level++;

  // The data: a bit at a time into bytes, then the padding.
  const room = dataBytes(version, level);
  const data = new Uint8Array(room);
  let filled = 0;
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--, filled++) {
      data[filled >> 3]! |= ((value >>> i) & 1) << (7 - (filled & 7));
    }
  };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  // The terminator and the bits up to a whole byte are zeros already.
  filled = Math.min(room * 8, filled + 4);
  for (let i = (filled + 7) >> 3, pad = 0xec; i < room; i++, pad ^= 0xec ^ 0x11) data[i] = pad;

  // The blocks, each with its error correction, and their bytes interleaved.
  const blocks = BLOCKS[level]![version]!;
  const eccLength = ECC[level]![version]!;
  const raw = rawBits(version) >> 3;
  const short = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks) - eccLength;
  const by = divisor(eccLength);
  const parts: [data: Uint8Array, ecc: Uint8Array][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const part = data.subarray(k, (k += shortLength + (i < short ? 0 : 1)));
    parts.push([part, remainder(part, by)]);
  }
  const words = new Uint8Array(raw);
  let w = 0;
  for (let i = 0; i <= shortLength; i++) {
    for (const [part] of parts) if (i < part.length) words[w++] = part[i]!;
  }
  for (let i = 0; i < eccLength; i++) for (const [, ecc] of parts) words[w++] = ecc[i]!;

  // The patterns every code has. `fixed` marks the modules they take.
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const fixed = new Uint8Array(size * size);
  const set = (x: number, y: number, dark: boolean | number): void => {
    modules[y * size + x] = dark ? 1 : 0;
    fixed[y * size + x] = 1;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const far = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, far !== 2 && far !== 4);
      }
    }
  }
  const align = alignments(version, size);
  const last = align.length - 1;
  align.forEach((cx, i) => {
    align.forEach((cy, j) => {
      // Not where the three finders are.
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });
  // The format information changes with the mask, so it is drawn for each.
  const format = (mask: number): void => {
    const value = (FORMAT[level]! << 3) | mask;
    let rem = value;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((value << 10) | rem) ^ 0x5412;
    const bit = (i: number): number => (bits >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, 1);
  };
  format(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, (bits >>> i) & 1);
      set(b, a, (bits >>> i) & 1);
    }
  }

  // The codewords, in the zigzag from the lower right corner.
  let bit = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (fixed[y * size + x] || bit >= raw * 8) continue;
        modules[y * size + x] = (words[bit >> 3]! >>> (7 - (bit & 7))) & 1;
        bit++;
      }
    }
  }

  // The mask with the lowest penalty.
  let best = modules;
  let lowest = Infinity;
  for (let index = 0; index < 8; index++) {
    const mask = MASKS[index]!;
    format(index);
    const trial = modules.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!fixed[y * size + x] && mask(x, y)) trial[y * size + x]! ^= 1;
      }
    }
    const score = penalty(trial, size);
    if (score < lowest) {
      lowest = score;
      best = trial;
    }
  }
  return { size, version, level: LEVELS[level]!, modules: best };
}

/** The quiet zone a reader wants around a code, in modules. */
export const QUIET = 4;

/** The dark modules as the path of an SVG, one module to a unit, inside the quiet zone. */
export function qrPath(code: Qr): string {
  const { size, modules } = code;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y * size + x]) continue;
      let end = x + 1;
      while (end < size && modules[y * size + end]) end++;
      d += `M${x + QUIET} ${y + QUIET}h${end - x}v1h${x - end}z`;
      x = end;
    }
  }
  return d;
}

/** A code as an SVG file: dark on white, whatever the theme is. */
export function qrSvg(code: Qr, pixels = 512): string {
  const side = code.size + QUIET * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${pixels}" height="${pixels}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${side}v${side}H0z"/><path d="${qrPath(code)}"/></svg>\n`;
}
