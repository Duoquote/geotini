// The warehouse functions in a stand-in for BigQuery's and Snowflake's
// JavaScript UDF environments. Neither service runs here, so this checks
// what can be checked without them:
//
// - the generated SQL parses into the functions we meant, and each code
//   blob is within the service's size limit;
// - the code runs in a bare V8 context (node:vm) with only the ECMAScript
//   built-ins: no require, process, Buffer, TextEncoder, timers or console,
//   and eval and new Function refused, as Snowflake refuses them;
// - each function body is called the way the service calls it: BigQuery
//   with the library loaded first or the code inline, by the parameter
//   names; Snowflake with the parameters in upper case, once in one
//   environment kept across rows and once in a fresh one per row;
// - the results match the codec on every conformance vector: decoding,
//   the canonical encoder, canonical(), and every refusal with its code;
// - with a check required and a positions limit at build time, both hold.
//
// It also writes dist/udf-expected.json, which test_python.py checks the
// Snowflake Python UDFs against.
//
//   node --test integrations/udf/test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAll, parseArgs, LIMITS } from './build.mjs';
import { encode, decode, canonical } from '../../src/js/src/geotini.js';
import { sphereGeometry } from '../../src/js/src/geoindex.js';

const vectors = (f) => JSON.parse(readFileSync(new URL(`../../vectors/${f}`, import.meta.url), 'utf8')).cases;
const decodeCases = vectors('decode.json').filter((c) => c.kind === 'geometry' && !c.options);
const invalidCases = vectors('invalid.json').filter((c) => c.kind === 'geometry' && !c.options);
const encodeCases = vectors('encode.json').filter((c) => c.kind === 'geometry' && Object.keys(c.options).every((k) => k === 'precision' || k === 'favor'));
const json = (v) => JSON.parse(JSON.stringify(v));  // what GeoJSON text holds: -0 is 0

// The functions in a SQL file, by name: parameters, return type, body, library.
function parse(sql, kind) {
  const out = {};
  const re = kind === 'bigquery'
    ? /CREATE (?:OR REPLACE |TEMP )FUNCTION (\S+)\(([^)]*)\)\nRETURNS (\w+)\nDETERMINISTIC\nLANGUAGE js\n(?:OPTIONS \(library = \[(.*?)\]\)\n)?AS r"""\n([\s\S]*?)\n""";/g
    : /CREATE OR REPLACE FUNCTION (\S+)\(([^)]*)\)\nRETURNS (\w+)\nLANGUAGE JAVASCRIPT\nRETURNS NULL ON NULL INPUT\nIMMUTABLE\nAS \$\$\n([\s\S]*?)\n\$\$;/g;
  for (const m of sql.matchAll(re)) {
    const [, name, params, ret] = m;
    const body = kind === 'bigquery' ? m[5] : m[4];
    out[name.replace(/`/g, '').replace(/^.*\./, '')] = { params: params.split(', ').map((p) => p.split(' ')[0]), ret, body, library: kind === 'bigquery' ? m[4] : undefined };
  }
  return out;
}

// A bare V8 context: ECMAScript only, no code from strings.
function sandbox() {
  return vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
}

// The environments, each a way to call a function by name with SQL's arguments.
function environments(dist) {
  const bq = (file) => parse(readFileSync(join(dist, 'bigquery', file), 'utf8'), 'bigquery');
  const sf = parse(readFileSync(join(dist, 'snowflake', 'geotini.sql'), 'utf8'), 'snowflake');
  const library = readFileSync(join(dist, 'bigquery', 'geotini-udf.js'), 'utf8');
  const make = (fns, { upper = false, lib = null, fresh = false, strict = false } = {}) => {
    let ctx = null;
    const compiled = {};
    return (name, ...args) => {
      if (!ctx || fresh) {
        ctx = sandbox();
        if (lib) vm.runInContext(lib, ctx);
        for (const k of Object.keys(compiled)) delete compiled[k];
      }
      const f = fns[name];
      compiled[name] ??= vm.runInContext(`(function (${f.params.map((p) => (upper ? p.toUpperCase() : p)).join(', ')}) {${strict ? "'use strict';" : ''}\n${f.body}\n})`, ctx);
      return compiled[name](...args);
    };
  };
  return {
    'BigQuery, library': make(bq('geotini-library.sql'), { lib: library }),
    'BigQuery, inline (reference codec)': make(bq('geotini-inline.sql')),
    'BigQuery, inline, strict mode': make(bq('geotini-inline.sql'), { strict: true }),
    'Snowflake': make(sf, { upper: true }),
    'Snowflake, a fresh environment per row': make(sf, { upper: true, fresh: true }),
  };
}

const dist = mkdtempSync(join(tmpdir(), 'geotini-udf-'));
const built = await buildAll(parseArgs(['--out', dist]));
const strictDist = mkdtempSync(join(tmpdir(), 'geotini-udf-strict-'));
await buildAll(parseArgs(['--out', strictDist, '--checksum', '--max-positions', '50', '--temp']));

test('the SQL holds every function, each within its service\'s size limit', () => {
  const names = ['geotini_decode', 'geotini_geography_json', 'geotini_encode', 'geotini_canonical', 'geotini_error'];
  for (const [file, kind, limit] of [['bigquery/geotini-inline.sql', 'bigquery', LIMITS.bigqueryInline], ['bigquery/geotini-library.sql', 'bigquery', LIMITS.bigqueryInline], ['snowflake/geotini.sql', 'snowflake', LIMITS.snowflakeBody]]) {
    const fns = parse(built[file], kind);
    assert.deepEqual(Object.keys(fns).sort(), [...names].sort(), file);
    const sizes = Object.entries(fns).map(([n, f]) => {
      const bytes = Buffer.byteLength(f.body);
      assert.ok(bytes <= limit, `${file} ${n}: ${bytes} bytes, over ${limit}`);
      return bytes;
    });
    console.log(`${file}: code blobs of ${Math.min(...sizes).toLocaleString('en')} to ${Math.max(...sizes).toLocaleString('en')} bytes, limit ${limit.toLocaleString('en')}`);
  }
  const lib = Buffer.byteLength(built['bigquery/geotini-udf.js']);
  assert.ok(lib <= LIMITS.bigqueryLibrary, `library ${lib}`);
  console.log(`bigquery/geotini-udf.js: ${lib.toLocaleString('en')} bytes, limit ${LIMITS.bigqueryLibrary.toLocaleString('en')}`);
  for (const f of ['geotini_to_geography', 'geotini_from_geography']) {
    assert.ok(built['bigquery/geotini-library.sql'].includes(`geotini.${f}\`(`), f);
    assert.ok(built['snowflake/geotini.sql'].includes(`FUNCTION ${f}(`), f);
  }
  assert.match(built['bigquery/geotini-library.sql'], /ST_GEOGFROMGEOJSON\(`geotini\.geotini_geography_json`\(s\)\)/);
  assert.match(built['snowflake/geotini.sql'], /TO_GEOGRAPHY\(geotini_geography_json\(s\)\)/);
});

test('the code needs nothing but ECMAScript: no Node APIs, no eval', () => {
  const ctx = sandbox();
  for (const name of ['require', 'process', 'Buffer', 'TextEncoder', 'TextDecoder', 'setTimeout', 'fetch', 'URL', 'atob']) {
    assert.equal(vm.runInContext(`typeof ${name}`, ctx), 'undefined', name);
  }
  assert.throws(() => vm.runInContext('eval("1")', ctx), (e) => e.name === 'EvalError');
  assert.throws(() => vm.runInContext('new Function("return 1")', ctx), (e) => e.name === 'EvalError');
  // the library as BigQuery loads it: a classic script that sets one global
  vm.runInContext(built['bigquery/geotini-udf.js'], ctx);
  assert.equal(vm.runInContext('Object.keys(geotini).sort().join()', ctx), 'canonical,decode,encode,error,geography');
  assert.doesNotMatch(built['bigquery/geotini-udf.js'], /\bimport\s*\(|\bexport\s|require\(/);
});

const expected = [];
test('every environment decodes, encodes and refuses the vectors as the codec does', () => {
  const envs = environments(dist);
  for (const c of decodeCases) {
    const row = { string: c.string, decode: json(c.geometry) };
    const g = sphereGeometry(c.geometry);
    row.geography = g && JSON.stringify(g);
    try { row.canonical6 = canonical(c.string, { to: { precision: 6 } }); } catch (e) { row.canonical6 = { error: e.name }; }
    expected.push(row);
  }
  for (const [env, call] of Object.entries(envs)) {
    const fresh = env.includes('fresh');
    const cases = fresh ? decodeCases.filter((_, i) => i % 25 === 0) : decodeCases;
    for (const c of cases) {
      const row = expected.find((r) => r.string === c.string);
      assert.deepStrictEqual(JSON.parse(call('geotini_decode', c.string)), row.decode, `${env} decode ${c.string}`);
      assert.equal(call('geotini_geography_json', c.string), row.geography, `${env} geography ${c.string}`);
      assert.equal(call('geotini_error', c.string), null, `${env} error ${c.string}`);
      if (typeof row.canonical6 === 'string') assert.equal(call('geotini_canonical', c.string, 6), row.canonical6, `${env} canonical ${c.string}`);
      else assert.throws(() => call('geotini_canonical', c.string, 6), `${env} canonical ${c.string}`);
    }
    for (const c of fresh ? encodeCases.slice(0, 40) : encodeCases) {
      assert.equal(call('geotini_encode', JSON.stringify(c.input), c.options.precision), c.string, `${env} encode ${c.string}`);
    }
    for (const c of fresh ? invalidCases.slice(0, 40) : invalidCases) {
      assert.equal(call('geotini_error', c.string), c.code, `${env} error ${c.string}`);
      assert.throws(() => call('geotini_decode', c.string), (e) => e.message.startsWith(`geotini ${c.code}:`), `${env} decode ${c.string}`);
    }
    // SQL NULL comes in as null (BigQuery) or not at all (Snowflake's RETURNS NULL ON NULL INPUT)
    assert.equal(call('geotini_decode', null), null);
    assert.equal(call('geotini_encode', null, 5), null);
    assert.equal(call('geotini_encode', '{"type":"Point","coordinates":[13.40495,52.52001]}', null), 'DZqSC6hPP');
    console.log(`${env}: ${cases.length} decode vectors, ${fresh ? 40 : encodeCases.length} encode, ${fresh ? 40 : invalidCases.length} invalid`);
  }
  for (const c of invalidCases) expected.push({ string: c.string, error: c.code });
  for (const c of encodeCases) expected.push({ input: c.input, precision: c.options.precision, encode: c.string });
  writeFileSync(join(dist, 'udf-expected.json'), JSON.stringify(expected));
  // integrations/dist only exists once build.mjs has run, and CI runs this first.
  mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../dist/udf-expected.json', import.meta.url), JSON.stringify(expected));
});

test('decoder options fixed at build time: a check required, and a positions limit', () => {
  const sql = parse(readFileSync(join(strictDist, 'bigquery', 'geotini-inline.sql'), 'utf8'), 'bigquery');
  const ctx = sandbox();
  const call = (name, ...args) => vm.runInContext(`(function (${sql[name].params.join(', ')}) {\n${sql[name].body}\n})`, ctx)(...args);
  const plain = 'TKxjLqBqz8ABYgECRc8-ULQIUA';
  assert.equal(call('geotini_error', plain), 'CHECKSUM');
  assert.throws(() => call('geotini_decode', plain), /^Error: geotini CHECKSUM/);
  assert.equal(call('geotini_error', call('geotini_encode', JSON.stringify(decode(plain)), 5)), 'CHECKSUM', 'encode writes no check');
  const small = encode(decode(plain), { checksum: true });
  assert.equal(call('geotini_error', small), null);
  assert.deepStrictEqual(JSON.parse(call('geotini_decode', small)), json(decode(plain)));
  const line = { type: 'LineString', coordinates: Array.from({ length: 60 }, (_, i) => [i / 100, i / 50]) };
  const big = encode(line, { checksum: true });
  assert.equal(call('geotini_error', big), 'LIMIT_EXCEEDED');
  assert.throws(() => call('geotini_canonical', big, 5), /^Error: geotini LIMIT_EXCEEDED/);
  assert.match(readFileSync(join(strictDist, 'bigquery', 'geotini-inline.sql'), 'utf8'), /CREATE TEMP FUNCTION geotini_decode\(s STRING\)/);
});
