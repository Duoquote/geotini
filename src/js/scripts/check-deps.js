// Fails when the package stops being dependency-free:
// - package.json has dependencies, optionalDependencies or peerDependencies
// - a file in src/ imports a package (anything but relative paths and node:
//   built-ins). The adapters take their map library from the caller.
//   node scripts/check-deps.js
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const problems = [];
for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'bundleDependencies']) {
  if (pkg[field] !== undefined) problems.push(`package.json has "${field}"`);
}
const allowed = (spec) => spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('node:');
const patterns = [
  /\b(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];
const dir = new URL('src/', root);
for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  const code = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  for (const re of patterns) for (const [, spec] of code.matchAll(re)) if (!allowed(spec)) problems.push(`src/${file} imports '${spec}'`);
}
if (problems.length) {
  console.error(`@duoquote/geotini must have no runtime dependencies:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('no runtime dependencies: package.json has none, and src/ only imports its own files');
