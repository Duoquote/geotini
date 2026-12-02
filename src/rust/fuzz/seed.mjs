// Seeds fuzz/corpus/decode with every string in ../../vectors.
//   node fuzz/seed.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = new URL('./corpus/decode/', import.meta.url);
mkdirSync(dir, { recursive: true });
let n = 0;
for (const name of ['encode.json', 'decode.json', 'invalid.json']) {
  const { cases } = JSON.parse(readFileSync(new URL(`../../../vectors/${name}`, import.meta.url), 'utf8'));
  for (const c of cases) {
    const s = Buffer.from(c.string, 'utf8');
    writeFileSync(new URL(createHash('sha1').update(s).digest('hex'), dir), s);
    n++;
  }
}
console.log(`${n} seeds`);
