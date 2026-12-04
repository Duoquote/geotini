// Minified and gzipped size of what an app ships for each import, checked
// against budgets.
//   node scripts/size.js           print the table, exit 1 over a budget
//   node scripts/size.js --json    machine-readable
// esbuild (bundle, minify, ESM, platform node) and zlib gzip level 9, the way
// the research measured Cairn, so the numbers compare.
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const from = (file, names) => `export ${names} from './src/${file}.js'`;

// Budgets in gzipped bytes, about 3% over the size when they were set, so
// CI catches real growth. Raise one on purpose, in the same commit.
// Last raised for the format freeze. The decoders got the canonical-form
// refusals, the long-form parameters -1 and -2, both checks and the option
// to require one (decode from 11,131 to 11,927). The encoder got the
// canonical encoder, which costs all six modes and writes wide strings and
// Z and M, in place of a three-mode one (encode from 13,453 to 16,086). The
// reference codec got the same rules, inspect() and canonical().
// The reference codec's two were raised again when it stopped unpacking a
// string into an array of bits. It reads them from the string now, judges
// the length first, and has loops where it spread arrays (10,241 to 10,562,
// its decode from 5,271 to 5,520).
// Six were raised for a decoder's limits, maxLength and maxPositions. They
// came with the validation of a decoder's options and with a counting copy
// of the three functions that decode a geometry, so that a string too short
// to be counted pays nothing. With the target of canonical(), which came
// right after: decode from 12,029 to 12,497, decodeLine from 12,410 to
// 12,848, everything from 28,297 to 28,960, /deckgl from 12,948 to 13,405,
// the reference codec from 10,562 to 10,846 and its decode from 5,520 to
// 5,763.
// Three were raised for the binary form (SPEC.md section 23), and two
// entries were added for it. Everything went from 28,957 to 31,888: seven
// new exports, and a decoder of values that has its own copy of the header,
// of the end checks and of the two short paths (a Point, a line), so that a
// string pays nothing for values. The reference codec went from 10,846 to
// 11,488, and its decode from 5,763 to 5,937, because its reader takes both
// forms. An import without a function for values grew by 9 to 45 bytes:
// the encoders ask a variable whether to hand out bytes, and the code that
// does is only reachable from encodeValue.
export const entries = [
  { name: 'everything', code: from('geotini', '*'), budget: 32850 },
  { name: 'import { decode }', code: from('geotini', '{ decode }'), budget: 12900 },
  { name: 'import { decodeLine }', code: from('geotini', '{ decodeLine }'), budget: 13250 },
  { name: 'import { encode }', code: from('geotini', '{ encode }'), budget: 16550 },
  { name: 'import { encodeLine, decodeLine }', code: from('geotini', '{ encodeLine, decodeLine }'), budget: 27900 },
  { name: 'import { decodeValue }', code: from('geotini', '{ decodeValue }'), budget: 11950 },
  { name: 'import { encodeValue, decodeValue }', code: from('geotini', '{ encodeValue, decodeValue }'), budget: 27750 },
  { name: '/reference (everything)', code: from('reference', '*'), budget: 11850 },
  { name: '/reference, import { decode }', code: from('reference', '{ decode }'), budget: 6100 },
  // The adapters, each with the codec it imports. Raised by 300 bytes in
  // December 2026, when they were within 100 bytes of the budgets and the
  // decoder started to count the UTF-8 bytes of a string it refuses for a
  // character outside ASCII (SPEC.md section 14), 105 bytes of decode:
  // leaflet then took 28,402, maplibre 28,349, openlayers 28,011, turf
  // 28,042 and google 28,592.
  { name: '/leaflet', code: from('leaflet', '*'), budget: 28700 },
  { name: '/maplibre', code: from('maplibre', '*'), budget: 28650 },
  { name: '/openlayers', code: from('openlayers', '*'), budget: 28300 },
  { name: '/deckgl', code: from('deckgl', '*'), budget: 13800 },
  { name: '/turf', code: from('turf', '*'), budget: 28350 },
  { name: '/google', code: from('google', '*'), budget: 28900 },
  // The database adapters, with the whole codec and geoindex.js (31,250 and 30,961 when set).
  // Raised from 32,200 and 31,900 with the binary form (binary: true), which
  // brings in the codec's value functions: 33,123 and 32,865 bytes then.
  { name: '/mongodb', code: from('mongodb', '*'), budget: 34100 },
  { name: '/redis', code: from('redis', '*'), budget: 33850 },
];

export async function measure(e) {
  const r = await build({
    stdin: { contents: e.code, resolveDir: root, loader: 'js' },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = r.outputFiles[0].contents;
  return { min: code.length, gzip: gzipSync(code, { level: 9 }).length };
}

if (import.meta.url === `file://${process.argv[1].startsWith('/') ? '' : '/'}${process.argv[1].replace(/\\/g, '/')}`) {
  const rows = [];
  for (const e of entries) rows.push({ ...e, ...(await measure(e)) });
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows.map(({ name, min, gzip, budget }) => ({ name, min, gzip, budget })), null, 2));
  else {
    console.log('| import | minified | gzip -9 | budget |\n|---|--:|--:|--:|');
    for (const r of rows) console.log(`| ${r.name} | ${r.min.toLocaleString('en')} | ${r.gzip.toLocaleString('en')} | ${r.budget.toLocaleString('en')}${r.gzip > r.budget ? ' OVER' : ''} |`);
  }
  if (rows.some((r) => r.gzip > r.budget)) process.exitCode = 1;
}
