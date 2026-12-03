// Canonical form (SPEC.md sections 16.3 to 16.5). A valid string is its
// geometry, its header options and its coding choices, and nothing else:
// written again from those three, it's the same string. The canonical
// encoder fixes the coding choices too, so of all the strings for a geometry
// exactly one is canonical, and canonical() finds it from any of them. It
// isn't always the shortest: the canonical encoder takes the cheapest
// parameter block by block, and a string that pays more in one block to pay
// less in the next ones can be shorter.
//
// GEOTINI_FUZZ sets the number of strings in the larger tests (default
// 30,000). The claims in SPEC.md were checked with 3,000,000.
import { test, ok, exact, rng } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { corpus, lines } from './corpus.js';

const A = Ref.ALPHABET;
const envCount = () => {
  try { return Number(globalThis.Deno ? Deno.env.get('GEOTINI_FUZZ') : globalThis.process?.env.GEOTINI_FUZZ) || 0; } catch { return 0; }
};
const valid = (s) => { try { Ref.decode(s); return true; } catch (e) { if (!e.code) throw e; return false; } };
const mapGeo = (g, fn) => (g.type === 'GeometryCollection' ? { type: g.type, geometries: g.geometries.map((m) => mapGeo(m, fn)) } : { type: g.type, coordinates: (function w(c) { return c.length && typeof c[0] === 'number' ? fn(c) : c.map(w); })(g.coordinates) });

// What a valid string must satisfy, whatever wrote it.
function checkValid(s) {
  const h = Ref.inspect(s);
  const same = { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum };
  // its structure is the only one there is: from its geometry and its own coding choices, the same string
  const again = Ref.encode(h.geometry, { ...same, choices: h.choices });
  ok(again === s, `${s} isn't what its geometry and coding choices give: ${again}`);
  // the canonical string for it is valid, is its own canonical form, and holds the same values
  const c = Ref.canonical(s);
  ok(Fast.canonical(s) === c, `the codecs disagree on canonical(${s}): ${Fast.canonical(s)} / ${c}`);
  ok(Fast.encode(h.geometry, { ...same, favor: 'size' }) === c, `favor "size" doesn't write canonical(${s})`);
  ok(Ref.canonical(c) === c && Fast.canonical(c) === c, `canonical(${s}) = ${c} isn't a fixed point`);
  exact(Fast.decode(c), h.geometry, `canonical(${s}) decodes to other values`);
  return c;
}

const seeds = () => {
  const out = [], r = rng(0x5eed5);
  let i = 0;
  const add = (g, o) => { try { out.push(Ref.encode(g, o)); } catch (e) { if (!(e instanceof RangeError)) throw e; } };
  for (const { geometry, options } of corpus()) {
    const o = typeof options === 'number' ? { precision: options } : options;
    i++;
    if (JSON.stringify(geometry).length > 6000) continue;
    add(geometry, o);
    out.push(Fast.encode(geometry, o), Fast.encode(geometry, { ...o, favor: 'speed' }));
    add(geometry, { ...o, checksum: i % 2 ? true : 'short' });
    add(geometry, { ...o, mode: i % 6 });
    if (i % 3 === 0) add(geometry, { ...o, precision: 8 + (i % 5), mode: (i >> 1) % 6 });
    if (i % 4 === 0) add(mapGeo(geometry, ([x, y, ...e]) => [x + 360, y, ...e]), { ...o, mode: (i >> 2) % 6 });
    if (i % 5 === 0) add(mapGeo(geometry, ([x, y, ...e]) => [x * 111320, y * 110540, ...e]), { ...o, precision: i % 3, mode: (i >> 1) % 6 });
    if (i % 7 === 0) add(geometry, { ...o, precision: i % 5 });
  }
  for (const { precision, points } of lines()) {
    for (let mode = 0; mode <= 5; mode++) add({ type: 'LineString', coordinates: points.slice(0, 2 + Math.floor(r() * 40)).map(([a, b]) => [b, a]) }, { precision, mode });
  }
  return out.filter((s) => s.length < 700);
};

test('every valid string is its geometry, options and coding choices; canonical() is a fixed point and what favor "size" writes', () => {
  let n = 0, other = 0;
  for (const s of seeds()) { if (checkValid(s) !== s) other++; n++; }
  ok(n > 5000 && other > 2000, `${n} strings, ${other} not canonical`);
});

// Damage a valid string in every way and keep whatever still decodes: these
// are valid strings no encoder wrote. If one of them were a second spelling
// of some geometry, writing it again from its own choices would give a
// different string.
test('strings no encoder wrote: every one that decodes is the only spelling of its structure', () => {
  const total = envCount() || 30000, r = rng(0xca11), below = (n) => Math.floor(r() * n), all = seeds(), pick = (a) => a[below(a.length)];
  const ops = [
    () => { let s = ''; for (let j = 0, n = 1 + below(40); j < n; j++) s += A[below(64)]; return s; },
    () => { const s = pick(all), p = below(s.length); return s.slice(0, p) + A[below(64)] + s.slice(p + 1); },
    () => { const s = pick(all), p = below(s.length); return s.slice(0, p) + s.slice(p + 1); },
    () => { const s = pick(all), p = below(s.length); return s.slice(0, p) + A[below(64)] + s.slice(p); },
    () => { const s = pick(all), p = below(s.length); return s.slice(0, p) + A[A.indexOf(s[p]) ^ (1 << below(6))] + s.slice(p + 1); },
    () => { const s = pick(all), p = below(Math.min(3, s.length)); return s.slice(0, p) + A[A.indexOf(s[p]) ^ (1 << below(6))] + s.slice(p + 1); },
    () => { const s = pick(all), t = pick(all), p = below(s.length); return s.slice(0, p) + t.slice(below(t.length)); },
    () => { const s = pick(all), p = below(s.length), n = 1 + below(8); return s.slice(0, p) + 'A'.repeat(n) + s.slice(p + n); },
  ];
  let found = 0, other = 0;
  for (let i = 0; i < total; i++) {
    const s = pick(ops)();
    if (!valid(s)) continue;
    found++;
    if (checkValid(s) !== s) other++;
  }
  ok(found > total / 20, `only ${found} of ${total} damaged strings decode`);
  ok(other > found / 10, `only ${other} of ${found} weren't canonical`);
});

test('two strings decode to the same values exactly when their canonical strings are equal', () => {
  const r = rng(0x7e57), groups = new Map();
  let n = 0;
  for (const { geometry, options } of corpus()) {
    if (n++ % 3 || JSON.stringify(geometry).length > 3000) continue;
    const o = typeof options === 'number' ? { precision: options } : options;
    const spellings = new Set([Fast.encode(geometry, o), Fast.encode(geometry, { ...o, favor: 'speed' }), Fast.encode(geometry, { ...o, favor: 'size' })]);
    for (let mode = 0; mode <= 5; mode++) { try { spellings.add(Ref.encode(geometry, { ...o, mode })); } catch (e) { if (!(e instanceof RangeError)) throw e; } }
    const canon = new Set([...spellings].map((s) => Fast.canonical(s)));
    ok(canon.size === 1, `${spellings.size} spellings of one geometry have ${canon.size} canonical forms`);
    const c = [...canon][0], key = JSON.stringify(Fast.decode(c)) + ' ' + JSON.stringify(Ref.inspect(c).precision) + JSON.stringify([Ref.inspect(c).zPrecision, Ref.inspect(c).mPrecision]);
    if (groups.has(key)) ok(groups.get(key) === c, 'the same values at the same precisions, two canonical strings');
    groups.set(key, c);
    // another geometry: move one coordinate by one unit
    const p = o.precision ?? 5; let moved = false;
    const g2 = mapGeo(geometry, (pos) => { if (moved || r() < 0.7) return pos; moved = true; return [pos[0] + 1 / 10 ** p, ...pos.slice(1)]; });
    if (moved && JSON.stringify(Fast.decode(Fast.encode(g2, o))) !== JSON.stringify(Fast.decode(c))) ok(Fast.canonical(Fast.encode(g2, o)) !== c, 'two geometries, one canonical string');
  }
  ok(groups.size > 100, `${groups.size} geometries`);
});

test('canonical() keeps the precisions and the kind of check of its string, and refuses what decode refuses', () => {
  const g = { type: 'LineString', coordinates: [[13.4, 52.5, 34.5, 7], [13.41, 52.51, 35, 8], [13.43, 52.5, 36.25, 9]] };
  for (const checksum of [false, true, 'short']) {
    for (const o of [{ precision: 6, zPrecision: 2, mPrecision: 0 }, { precision: 9, zPrecision: 0, mPrecision: 3 }, { precision: 0, zPrecision: 13, mPrecision: 1 }]) {
      const s = Fast.encode(g, { ...o, checksum }), c = Fast.canonical(s), h = Ref.inspect(c);
      ok(h.precision === o.precision && h.zPrecision === o.zPrecision && h.mPrecision === o.mPrecision && h.checksum === checksum, `${s} -> ${c}`);
      ok(c === Fast.encode(g, { ...o, checksum, favor: 'size' }), 'canonical() is favor "size" at the same options');
    }
  }
  for (const s of ['', 'B', '8A', 'DZqSC6hP', Fast.encode(g, { checksum: true }).slice(0, -1) + '_']) {
    let a = 'accepted', b = 'accepted';
    try { Fast.canonical(s); } catch (e) { a = e.code; }
    try { Fast.decode(s); } catch (e) { b = e.code; }
    ok(a === b && a !== 'accepted', `canonical(${JSON.stringify(s)}): ${a}, decode: ${b}`);
  }
  let threw = false;
  try { Fast.canonical(5); } catch (e) { threw = e instanceof TypeError; }
  ok(threw, 'canonical(5) is a TypeError');
});

// canonical(str) keeps what its string says about itself, so one geometry
// has a canonical string at every precision and with every kind of check:
// 48 for a Point, 768 with Z, 12,288 with Z and M. A key for strings from
// elsewhere needs a target the application fixes: canonical(str, { to }).
const CODECS = [['Fast', Fast], ['Ref', Ref]];
const thrown = (fn) => { try { fn(); return 'nothing'; } catch (e) { return e.code ?? e.name; } };

test('one geometry has many canonical strings, and one at a target: canonical(str, { to })', () => {
  for (const [coordinates, count] of [[[], 48], [[0, 0], 48], [[0, 0, 0], 768], [[0, 0, 0, 0], 12288]]) {
    const g = { type: 'Point', coordinates }, own = new Set(), at5 = new Set(), atTarget = new Set(), target = { precision: 7, zPrecision: 2, mPrecision: 0, checksum: 'short' };
    const dims = coordinates.length;
    for (let p = 0; p <= 15; p++) for (let zp = 0; zp <= (dims > 2 ? 15 : 0); zp++) for (let mp = 0; mp <= (dims > 3 ? 15 : 0); mp++) for (const checksum of [false, 'short', true]) {
      const s = Fast.encode(g, { precision: p, zPrecision: zp, mPrecision: mp, checksum, favor: 'size' });
      ok(Fast.canonical(s) === s, `${s} is canonical`);
      exact(Fast.decode(s), g, s);
      own.add(s);
      at5.add(Fast.canonical(s, { to: 5 }));
      atTarget.add(Fast.canonical(s, { to: target }));
      if (own.size % 97 === 1) ok(Ref.canonical(s, { to: target }) === Fast.canonical(s, { to: target }) && Ref.canonical(s, { to: 5 }) === Fast.canonical(s, { to: 5 }), `the codecs disagree on ${s}`);
    }
    ok(own.size === count, `${JSON.stringify(coordinates)}: ${own.size} canonical strings`);
    ok(at5.size === 1 && [...at5][0] === Fast.encode(g, { precision: 5, favor: 'size' }), `${JSON.stringify(coordinates)}: ${at5.size} strings at precision 5`);
    ok(atTarget.size === 1 && [...atTarget][0] === Fast.encode(g, { ...target, favor: 'size' }), `${JSON.stringify(coordinates)}: ${atTarget.size} strings at the target`);
  }
});

test('canonical(str, { to }) is encode(decode(str), { ...to, favor: "size" }) on both codecs, and takes nothing else from the string', () => {
  const targets = [5, 0, 7, 9, {}, { precision: 6 }, { precision: 6, checksum: true }, { checksum: 'short' }, { precision: 3, zPrecision: 1, mPrecision: 0 }, { precision: 8, zPrecision: 0 }, { zPrecision: 2, favor: 'size' }, { precision: 5, zPrecision: null, mPrecision: undefined, checksum: false }];
  let n = 0, checked = 0;
  for (const { geometry, precision, options } of corpus()) {
    if (n++ % 7 || JSON.stringify(geometry).length > 4000) continue;
    const o = { precision, ...options };
    for (const checksum of [false, true]) {
      const s = Fast.encode(geometry, { ...o, checksum }), g = Fast.decode(s);
      for (const to of targets) {
        let want;
        try { want = Fast.encode(g, typeof to === 'number' ? { precision: to, favor: 'size' } : { ...to, favor: 'size' }); } catch (e) {
          // projected metres don't fit at 9 decimals: then canonical says what encode says
          ok(e instanceof RangeError && thrown(() => Fast.canonical(s, { to })) === 'RangeError' && thrown(() => Ref.canonical(s, { to })) === 'RangeError', `${s} at ${JSON.stringify(to)}: ${e}`);
          continue;
        }
        ok(Fast.canonical(s, { to }) === want, `Fast.canonical(${s}, { to: ${JSON.stringify(to)} })`);
        ok(Ref.canonical(s, { to }) === want, `Ref.canonical(${s}, { to: ${JSON.stringify(to)} })`);
        ok(Ref.encode(g, to) === want, `Ref.encode at ${JSON.stringify(to)}`);
        // its own canonical string at the same target, from any spelling of the geometry
        ok(Fast.canonical(want, { to }) === want, `canonical(${want}, { to: ${JSON.stringify(to)} }) isn't a fixed point`);
        ok(Fast.canonical(Fast.encode(geometry, { ...o, favor: 'speed' }), { to }) === want, 'another spelling, another string at the target');
        checked++;
      }
      // no target, or none given: the string's own settings, as before
      for (const none of [undefined, {}, { to: undefined }, { to: null }]) for (const [name, mod] of CODECS) ok(mod.canonical(s, none) === Fast.encode(geometry, { ...o, checksum, favor: 'size' }), `${name}.canonical(${s}, ${JSON.stringify(none)})`);
    }
  }
  ok(checked > 1000, `${checked} strings and targets`);
  // an encode after it is at encode's own defaults again
  const p = { type: 'Point', coordinates: [1.123456789, 2] };
  Fast.canonical(Fast.encode(p, 9), { to: { precision: 9, checksum: true } });
  ok(Fast.encode(p) === Fast.encode(p, { precision: 5, checksum: false }) && Fast.encodeLine([[2, 1]]) === Fast.encodeLine([[2, 1]], 5), 'the target of one call stays for the next');
});

test('canonical(str, options): the input can be required to carry a check and is held to the caps, the target is judged first', () => {
  const g = { type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] };
  const plain = Fast.encode(g), checked = Fast.encode(g, { checksum: true }), short = Fast.encode(g, { checksum: 'short' });
  for (const [name, mod] of CODECS) {
    // checksum is about the string that comes in, as in decode; to.checksum is about the one that goes out
    ok(thrown(() => mod.canonical(plain, { checksum: true })) === 'CHECKSUM' && thrown(() => mod.canonical(plain, { checksum: true, to: 5 })) === 'CHECKSUM', `${name}: a required check that isn't there`);
    ok(mod.canonical(checked, { checksum: true }) === Fast.encode(g, { checksum: true, favor: 'size' }), `${name}: its own check kept without a target`);
    ok(mod.canonical(checked, { checksum: true, to: 5 }) === Fast.encode(g, { favor: 'size' }), `${name}: no check at a target that asks for none`);
    ok(mod.canonical(short, { checksum: 'short', to: { checksum: true } }) === Fast.encode(g, { checksum: true, favor: 'size' }), `${name}: the target's check`);
    ok(mod.canonical(plain, { to: { checksum: 'short' } }) === Fast.encode(g, { checksum: 'short', favor: 'size' }), `${name}: a check added`);
    // the caps of decode
    ok(thrown(() => mod.canonical(plain, { maxPositions: 4, to: 5 })) === 'LIMIT_EXCEEDED' && mod.canonical(plain, { maxPositions: 5, to: 5 }) === mod.canonical(plain, { to: 5 }), `${name}: maxPositions`);
    ok(thrown(() => mod.canonical(plain, { maxLength: plain.length - 1, to: 5 })) === 'LIMIT_EXCEEDED', `${name}: maxLength`);
    // A target that can't be is the caller's mistake whatever the string is.
    for (const to of [16, -1, 1.5, '5', true, 5n, { precision: 99 }, { zPrecision: -1 }, { mPrecision: 2.5 }, { checksum: 'none' }, { checksum: 1 }, { favor: 'speed' }, { favor: 'fast' }]) {
      for (const s of [plain, '!!!', '', 'A'.repeat(50)]) ok(thrown(() => mod.canonical(s, { to })) === 'RangeError', `${name}.canonical(${JSON.stringify(s)}, { to: ${typeof to === 'bigint' ? '5n' : JSON.stringify(to)} }): ${thrown(() => mod.canonical(s, { to }))}`);
    }
    // and the options of decode come before it
    ok(thrown(() => mod.canonical(plain, { checksum: 'none', to: 5 })) === 'RangeError' && thrown(() => mod.canonical(plain, { maxLength: -1, to: 5 })) === 'RangeError' && thrown(() => mod.canonical(plain, 5)) === 'TypeError', `${name}: the options of decode`);
    ok(thrown(() => mod.canonical(5, { to: 99 })) === 'TypeError', `${name}: not a string`);
    // a string that's refused keeps its code at a good target
    for (const s of ['', 'B', '8A', '!!!']) ok(thrown(() => mod.canonical(s, { to: 6 })) === thrown(() => mod.decode(s)), `${name}.canonical(${JSON.stringify(s)}, { to: 6 })`);
    // a target the geometry doesn't fit is what encode says about it
    const far = Fast.encode({ type: 'Point', coordinates: [180, 90] });
    ok(thrown(() => mod.canonical(far, { to: 15 })) === 'RangeError' && thrown(() => mod.encode({ type: 'Point', coordinates: [180, 90] }, 15)) === 'RangeError', `${name}: a coordinate too large for the target`);
  }
});

test('one string per line: encodeLine(points) and encode(LineString) agree at every setting', () => {
  const r = rng(0x11e5);
  let n = 0;
  const each = (pts, base) => {
    for (const favor of [undefined, 'speed', 'size']) {
      for (const checksum of [false, true, 'short']) {
        const o = { ...base, favor, checksum };
        const a = Fast.encodeLine(pts, o), b = Fast.encode({ type: 'LineString', coordinates: pts.map(([y, x, ...e]) => [x, y, ...e]) }, o);
        ok(a === b, `favor ${favor}, checksum ${checksum}, ${pts.length} points at ${JSON.stringify(base)}: ${a} / ${b}`);
        n++;
      }
    }
  };
  for (const { precision, points } of lines()) {
    for (const len of [0, 1, 2, 3, 16, 17, 18, 19, 20, 63, 64, 65, 66, 200, points.length]) {
      if (len > points.length) continue;
      const pts = points.slice(0, len);
      each(pts, { precision });
      if (len > 2 && len < 300) { each(pts.concat([pts[0]]), { precision }); each(pts.map(([a, b]) => [a + 400, b]), { precision }); }
      if (len && len < 70) { each(pts, { precision: 9 }); each(pts.map(([a, b], i) => [a, b, 100 + i * r()]), { precision, zPrecision: 1 }); }
    }
  }
  ok(n > 2000, `${n} lines`);
});

// The short check is the 12 high bits of the CRC-32C: a damaged string
// passes it once in 4,096 at random, and never for a burst of up to 12 bits.
// The full one is all 32 bits. Both sit behind a header that says which
// check follows, so damage that rewrites the header can drop the check:
// requiring it on decode closes that.
test('the short and the full check: what damage they let through', () => {
  const r = rng(0xc4ec), below = (n) => Math.floor(r() * n), rounds = Math.max(4, Math.round((envCount() || 30000) / 7500));
  const strings = { false: [], short: [], true: [] };
  for (const { geometry, options } of corpus()) {
    const o = typeof options === 'number' ? { precision: options } : options;
    for (const checksum of [false, 'short', true]) { const s = Fast.encode(geometry, { ...o, checksum }); if (s.length >= 4 && s.length < 300) strings[checksum].push(s); }
  }
  const edits = [
    (s) => { const p = below(s.length); let c; do c = A[below(64)]; while (c === s[p]); return s.slice(0, p) + c + s.slice(p + 1); },
    (s) => { const p = below(s.length); return s.slice(0, p) + s.slice(p + 1); },
    (s) => { const p = below(s.length + 1); return s.slice(0, p) + A[below(64)] + s.slice(p); },
    (s) => { const p = below(s.length - 1); return s[p] === s[p + 1] ? null : s.slice(0, p) + s[p + 1] + s[p] + s.slice(p + 2); },
    (s) => s.slice(0, 1 + below(s.length - 1)),
    (s) => { let t = s; for (let i = 0; i < 2; i++) { const p = below(t.length); let c; do c = A[below(64)]; while (c === t[p]); t = t.slice(0, p) + c + t.slice(p + 1); } return t === s ? null : t; },
  ];
  const rate = {};
  for (const kind of ['false', 'short', 'true']) {
    let n = 0, pass = 0, passRequired = 0;
    for (const s of strings[kind]) for (let i = 0; i < rounds; i++) for (const edit of edits) {
      const t = edit(s); if (t === null || t === s) continue;
      n++;
      try { Fast.decode(t); pass++; } catch (e) { if (!e.code) throw e; }
      if (kind !== 'false') { try { Fast.decode(t, { checksum: true }); passRequired++; } catch (e) { if (!e.code) throw e; } }
    }
    rate[kind] = { n, pass, passRequired };
  }
  ok(rate.false.pass > rate.false.n / 10, `without a check, ${rate.false.pass} of ${rate.false.n} damaged strings decode`);
  // 1 in 4,096 for damage the short check sees, plus the strings whose damage dropped the check
  ok(rate.short.pass < rate.short.n / 500, `short check: ${rate.short.pass} of ${rate.short.n} damaged strings decode`);
  ok(rate.true.pass < rate.true.n / 500, `full check: ${rate.true.pass} of ${rate.true.n} damaged strings decode`);
  ok(rate.short.passRequired <= rate.short.pass && rate.short.passRequired < rate.short.n / 1000, `short check, required: ${rate.short.passRequired} of ${rate.short.n}`);
  ok(rate.true.passRequired === 0, `full check, required: ${rate.true.passRequired} of ${rate.true.n} damaged strings decode`);
});

// One character replaced by another changes 8 bits of what the CRC covers.
// The full check sees every such change. The short one keeps 12 of the 32
// bits, so it sees all but about 1 in 4,096 of them, like any other damage.
test('one character replaced: never past a required full check, about 1 in 4,096 past a required short one', () => {
  const r = rng(0xb0057), below = (n) => Math.floor(r() * n);
  let n = 0, short = 0;
  for (const { geometry, options } of corpus()) {
    const o = typeof options === 'number' ? { precision: options } : options;
    for (const checksum of [true, 'short']) {
      const s = Fast.encode(geometry, { ...o, checksum });
      if (s.length > 200) continue;
      for (let k = 0; k < 2; k++) {
        const p = below(s.length);
        for (let v = 0; v < 64; v++) {
          if (A[v] === s[p]) continue;
          const t = s.slice(0, p) + A[v] + s.slice(p + 1);
          let pass = true;
          try { Fast.decode(t, { checksum: true }); } catch (e) { if (!e.code) throw e; pass = false; }
          if (checksum === true) ok(!pass, `${s} with character ${p} replaced by ${A[v]} passes its full check`);
          else { n++; if (pass) short++; }
        }
      }
    }
  }
  ok(n > 50000 && short < n / 1000, `short check: ${short} of ${n} single-character replacements pass`);
});
