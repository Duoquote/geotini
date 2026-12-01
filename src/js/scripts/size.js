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
export const entries = [
  { name: 'everything', code: from('geotini', '*'), budget: 26750 },
  { name: 'import { decode }', code: from('geotini', '{ decode }'), budget: 11400 },
  { name: 'import { decodeLine }', code: from('geotini', '{ decodeLine }'), budget: 11850 },
  { name: 'import { encode }', code: from('geotini', '{ encode }'), budget: 13850 },
  { name: 'import { encodeLine, decodeLine }', code: from('geotini', '{ encodeLine, decodeLine }'), budget: 26000 },
  { name: '/reference (everything)', code: from('reference', '*'), budget: 9650 },
  { name: '/reference, import { decode }', code: from('reference', '{ decode }'), budget: 4750 },
  // The adapters, each with the codec it imports.
  { name: '/leaflet', code: from('leaflet', '*'), budget: 24900 },
  { name: '/maplibre', code: from('maplibre', '*'), budget: 24850 },
  { name: '/openlayers', code: from('openlayers', '*'), budget: 24500 },
  { name: '/deckgl', code: from('deckgl', '*'), budget: 12450 },
  { name: '/turf', code: from('turf', '*'), budget: 24550 },
  { name: '/google', code: from('google', '*'), budget: 26700 },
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
