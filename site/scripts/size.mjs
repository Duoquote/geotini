// Checks the built files against budgets.json. Run after `npm run build`.
// Fails when a group is over its budget, when a built script or stylesheet
// belongs to no group (a new chunk needs a budget of its own), or when a
// group matches nothing (a renamed chunk would otherwise pass unchecked).
//
//   node scripts/size.mjs           the table, exit 1 over budget
//   node scripts/size.mjs --json    the numbers as JSON

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const { groups, totals } = JSON.parse(
  readFileSync(new URL('../budgets.json', import.meta.url), 'utf8'),
);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const sizes = Object.fromEntries(Object.keys(groups).map((g) => [g, { gzip: 0, files: [] }]));
const stray = [];
for (const path of walk(dist)) {
  const rel = relative(dist, path).replaceAll('\\', '/');
  if (!/\.(m?js|css)$/.test(rel)) continue;
  const group = Object.keys(groups).find((g) => new RegExp(groups[g].match).test(rel));
  if (!group) {
    stray.push(rel);
    continue;
  }
  sizes[group].gzip += gzipSync(readFileSync(path), { level: 9 }).length;
  sizes[group].files.push(rel);
}

const rows = [];
let failed = false;
for (const [name, { budget }] of Object.entries(groups)) {
  const { gzip, files } = sizes[name];
  const ok = files.length > 0 && gzip <= budget;
  failed ||= !ok;
  rows.push({ name, gzip, budget, ok, note: files.length === 0 ? 'no file matches' : '' });
}
for (const [name, { groups: members, budget }] of Object.entries(totals)) {
  const gzip = members.reduce((sum, g) => sum + sizes[g].gzip, 0);
  const ok = gzip <= budget;
  failed ||= !ok;
  rows.push({ name: `${name} (total)`, gzip, budget, ok, note: members.join(' + ') });
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ rows, stray }, null, 2));
} else {
  const n = (v) => v.toLocaleString('en-US').padStart(9);
  console.log('group                  gzip B   budget B   used');
  for (const r of rows) {
    const used = `${Math.round((r.gzip / r.budget) * 100)}%`.padStart(5);
    console.log(
      `${r.name.padEnd(19)}${n(r.gzip)}  ${n(r.budget)}  ${used}  ${r.ok ? 'ok' : 'OVER'}  ${r.note}`,
    );
  }
  for (const s of stray) console.log(`no budget for ${s}: add a group to budgets.json`);
}

if (stray.length > 0) failed = true;
process.exit(failed ? 1 : 0);
