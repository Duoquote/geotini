// Builds the geotini functions for BigQuery and Snowflake: the JavaScript
// bundles, the SQL that creates the functions around them, and for
// Snowflake's Python UDFs a zip of the pure Python package.
//
//   node integrations/udf/build.mjs [options]
//
//   --out DIR              where to write, integrations/dist by default
//   --dataset NAME         BigQuery dataset of the functions (default geotini)
//   --temp                 BigQuery TEMP functions instead, for one script
//   --library URL          where geotini-udf.js will be in Cloud Storage
//   --schema NAME          Snowflake schema of the functions (default: the current one)
//   --stage NAME           Snowflake stage of geotini.zip (default @geotini)
//   --runtime VERSION      Snowflake's Python runtime (default 3.12)
//   --checksum             every function that reads a string requires a check
//   --max-length N         decode's maxLength (default 2^24)
//   --max-positions N      decode's maxPositions (default 2^20), or inf
//
// It writes:
//   bigquery/geotini-udf.js        the fast codec, for library= in Cloud Storage
//   bigquery/geotini-library.sql   the functions over that file
//   bigquery/geotini-inline.sql    the functions with the reference codec in each (no Cloud Storage)
//   snowflake/geotini.sql          JavaScript UDFs with the fast codec in each
//   snowflake/geotini-python.sql   Python UDFs over the pure package in a stage
//   snowflake/geotini.zip          that package
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '..', '..');

// The limits the functions are checked against (integrations/udf/test.mjs).
export const LIMITS = {
  bigqueryInline: 32 * 1024,    // "An inline code blob in a UDF can be up to 32 KB in size."
  bigqueryLibrary: 1024 * 1024, // "The maximum size of each JavaScript code resource is one MB."
  snowflakeBody: 100 * 1024,    // "Snowflake recommends limiting the size to 100 KB."
};

export function parseArgs(argv) {
  const o = { out: join(here, '..', 'dist'), dataset: 'geotini', temp: false, library: 'gs://YOUR_BUCKET/geotini-udf.js',
    schema: null, stage: '@geotini', runtime: '3.12', checksum: false, maxLength: undefined, maxPositions: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--out') o.out = v();
    else if (a === '--dataset') o.dataset = v();
    else if (a === '--temp') o.temp = true;
    else if (a === '--library') o.library = v();
    else if (a === '--schema') o.schema = v();
    else if (a === '--stage') o.stage = v();
    else if (a === '--runtime') o.runtime = v();
    else if (a === '--checksum') o.checksum = true;
    else if (a === '--max-length') o.maxLength = limit(v());
    else if (a === '--max-positions') o.maxPositions = limit(v());
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}
const limit = (v) => (v === 'inf' ? Infinity : Number.isInteger(+v) && +v >= 0 ? +v : (() => { throw new Error(`a limit is an integer or inf: ${v}`); })());
const js = (v) => (v === undefined ? 'undefined' : v === Infinity ? 'Infinity' : JSON.stringify(v));

// The API as one script that sets the global `name`, with the codec picked.
async function bundle(codec, o, name) {
  const r = await build({
    entryPoints: [join(here, 'api.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: name,
    target: 'es2020',
    platform: 'neutral',
    write: false,
    legalComments: 'none',
    define: { GEOTINI_CHECKSUM: js(o.checksum || undefined), GEOTINI_MAX_LENGTH: js(o.maxLength), GEOTINI_MAX_POSITIONS: js(o.maxPositions) },
    plugins: [{
      name: 'codec',
      setup(b) {
        b.onResolve({ filter: /^geotini-codec$/ }, () => ({ path: join(repo, 'src', 'js', 'src', codec === 'fast' ? 'geotini.js' : 'reference.js') }));
      },
    }],
  });
  return r.outputFiles[0].text.trim();
}

// A bundle as an expression that's evaluated once per JavaScript
// environment: the first call keeps the API on the global object, the
// next ones in the same environment reuse it. The global's name has a hash
// of the code in it, so two builds (another codec, other limits) never
// share one.
const once = (code, name) => {
  const g = '__geotini_' + createHash('sha256').update(code).digest('hex').slice(0, 12);
  return `var geotini = globalThis.${g} || (globalThis.${g} = (function () {\n${code}\nreturn ${name};\n})());\n`;
};

// Name, SQL parameters, return type, and the call into the API.
const FUNCTIONS = [
  ['geotini_decode', [['s', 'STRING']], 'STRING', 'geotini.decode(s)', 'The GeoJSON text of a geotini string, Z and M included.'],
  ['geotini_geography_json', [['s', 'STRING']], 'STRING', 'geotini.geography(s)', 'The GeoJSON a GEOGRAPHY is made from: 2D, rings closed. NULL without positions.'],
  ['geotini_encode', [['geojson', 'STRING'], ['decimals', 'FLOAT64']], 'STRING', 'geotini.encode(geojson, decimals)', 'The canonical geotini string for GeoJSON text, at decimals (5 when NULL).'],
  ['geotini_canonical', [['s', 'STRING'], ['decimals', 'FLOAT64']], 'STRING', 'geotini.canonical(s, decimals)', 'The canonical string for a geotini string, at decimals (5 when NULL), without a check.'],
  ['geotini_error', [['s', 'STRING']], 'STRING', 'geotini.error(s)', 'The error code a string is refused with, or NULL when it decodes.'],
  // The binary form (SPEC.md section 23): BYTES in BigQuery, BINARY in Snowflake.
  ['geotini_decode_value', [['b', 'BYTES']], 'STRING', 'geotini.decodeValue(b)', 'The GeoJSON text of a geotini binary value, Z and M included.'],
  ['geotini_geography_json_value', [['b', 'BYTES']], 'STRING', 'geotini.geographyValue(b)', 'geotini_geography_json for a binary value.'],
  ['geotini_encode_value', [['geojson', 'STRING'], ['decimals', 'FLOAT64']], 'BYTES', 'geotini.encodeValue(geojson, decimals)', 'The canonical geotini binary value for GeoJSON text, at decimals (5 when NULL).'],
  ['geotini_canonical_value', [['b', 'BYTES'], ['decimals', 'FLOAT64']], 'BYTES', 'geotini.canonicalValue(b, decimals)', 'The canonical binary value for a binary value, at decimals (5 when NULL), without a check.'],
  ['geotini_to_value', [['s', 'STRING']], 'BYTES', 'geotini.toValue(s)', 'The binary value of a geotini string.'],
  ['geotini_from_value', [['b', 'BYTES']], 'STRING', 'geotini.fromValue(b)', 'The geotini string of a binary value.'],
  ['geotini_error_value', [['b', 'BYTES']], 'STRING', 'geotini.errorValue(b)', 'The error code a binary value is refused with, or NULL when it decodes.'],
];

function bigquery(o, body, library) {
  const name = (f) => (o.temp ? f : `\`${o.dataset}.${f}\``);
  const create = o.temp ? 'CREATE TEMP FUNCTION' : 'CREATE OR REPLACE FUNCTION';
  let sql = header(o, library ? `BigQuery, the functions over ${o.library}` : 'BigQuery, the functions with the reference codec inline');
  for (const [f, params, ret, call, doc] of FUNCTIONS) {
    // BigQuery takes BYTES back from JavaScript as base64 text.
    const code = `${body}return ${ret === 'BYTES' ? `geotini.base64(${call})` : call};`;
    if (code.includes('"""')) throw new Error('the code holds """, which ends a raw string');
    sql += `-- ${doc}\n${create} ${name(f)}(${params.map(([p, t]) => `${p} ${t}`).join(', ')})\nRETURNS ${ret}\nDETERMINISTIC\nLANGUAGE js\n`;
    if (library) sql += `OPTIONS (library = [${JSON.stringify(o.library)}])\n`;
    sql += `AS r"""\n${code}\n""";\n\n`;
  }
  sql += `-- A GEOGRAPHY from a geotini string. Z and M are dropped: GEOGRAPHY is 2D.
${create} ${name('geotini_to_geography')}(s STRING)
RETURNS GEOGRAPHY
AS (ST_GEOGFROMGEOJSON(${name('geotini_geography_json')}(s)));

-- The canonical geotini string for a GEOGRAPHY, at decimals (5 when NULL).
${create} ${name('geotini_from_geography')}(g GEOGRAPHY, decimals FLOAT64)
RETURNS STRING
AS (${name('geotini_encode')}(ST_ASGEOJSON(g), decimals));

-- A GEOGRAPHY from a geotini binary value.
${create} ${name('geotini_to_geography_value')}(b BYTES)
RETURNS GEOGRAPHY
AS (ST_GEOGFROMGEOJSON(${name('geotini_geography_json_value')}(b)));

-- The canonical geotini binary value for a GEOGRAPHY, at decimals (5 when NULL).
${create} ${name('geotini_from_geography_value')}(g GEOGRAPHY, decimals FLOAT64)
RETURNS BYTES
AS (${name('geotini_encode_value')}(ST_ASGEOJSON(g), decimals));
`;
  return sql;
}

function snowflake(o, body) {
  const name = (f) => (o.schema ? `${o.schema}.${f}` : f);
  const types = { STRING: 'VARCHAR', FLOAT64: 'FLOAT', BYTES: 'BINARY' };
  let sql = header(o, 'Snowflake, JavaScript UDFs with the fast codec in each');
  for (const [f, params, ret, call, doc] of FUNCTIONS) {
    // Snowflake hands a JavaScript UDF its arguments in upper case.
    let c = call;
    for (const [p] of params) c = c.replace(new RegExp(`\\b${p}\\b`), p.toUpperCase());
    const code = `${body}return ${c};`;
    if (code.includes('$$')) throw new Error('the code holds $$, which ends the body');
    const args = params.map(([p, t]) => `${p} ${p === 'geojson' ? 'VARIANT' : types[t]}`);
    sql += `-- ${doc}\nCREATE OR REPLACE FUNCTION ${name(f)}(${args.join(', ')})\nRETURNS ${types[ret]}\nLANGUAGE JAVASCRIPT\nRETURNS NULL ON NULL INPUT\nIMMUTABLE\nAS $$\n${code}\n$$;\n\n`;
  }
  sql += `-- A GEOGRAPHY from a geotini string. Z and M are dropped: GEOGRAPHY is 2D.
CREATE OR REPLACE FUNCTION ${name('geotini_to_geography')}(s VARCHAR)
RETURNS GEOGRAPHY
AS $$ TO_GEOGRAPHY(${name('geotini_geography_json')}(s)) $$;

-- The canonical geotini string for a GEOGRAPHY, at decimals.
CREATE OR REPLACE FUNCTION ${name('geotini_from_geography')}(g GEOGRAPHY, decimals FLOAT)
RETURNS VARCHAR
AS $$ ${name('geotini_encode')}(ST_ASGEOJSON(g), decimals) $$;

-- A GEOGRAPHY from a geotini binary value.
CREATE OR REPLACE FUNCTION ${name('geotini_to_geography_value')}(b BINARY)
RETURNS GEOGRAPHY
AS $$ TO_GEOGRAPHY(${name('geotini_geography_json_value')}(b)) $$;

-- The canonical geotini binary value for a GEOGRAPHY, at decimals.
CREATE OR REPLACE FUNCTION ${name('geotini_from_geography_value')}(g GEOGRAPHY, decimals FLOAT)
RETURNS BINARY
AS $$ ${name('geotini_encode_value')}(ST_ASGEOJSON(g), decimals) $$;
`;
  return sql;
}

// The Python UDFs: each handler imports geotini from the staged zip.
const PY_FUNCTIONS = [
  ['geotini_decode', 's VARCHAR', 'VARCHAR', 'def run(s):\n    return json.dumps(geotini.decode(s, **READ), separators=(",", ":"))'],
  ['geotini_to_geography', 's VARCHAR', 'GEOGRAPHY', 'def run(s):\n    return sphere_geometry(geotini.decode(s, **READ))'],
  ['geotini_encode', 'geojson VARIANT, decimals NUMBER', 'VARCHAR', 'def run(geojson, decimals):\n    g = json.loads(geojson) if isinstance(geojson, str) else geojson\n    return geotini.encode(g, precision=decimals, favor="size")'],
  ['geotini_from_geography', 'g GEOGRAPHY, decimals NUMBER', 'VARCHAR', 'def run(g, decimals):\n    return geotini.encode(g, precision=decimals, favor="size")'],
  ['geotini_canonical', 's VARCHAR, decimals NUMBER', 'VARCHAR', 'def run(s, decimals):\n    return geotini.canonical(s, to={"precision": decimals}, **READ)'],
  ['geotini_error', 's VARCHAR', 'VARCHAR', 'def run(s):\n    try:\n        geotini.decode(s, **READ)\n    except geotini.GeotiniError as e:\n        return e.code\n    return None'],
  // The binary form: Snowflake hands a Python UDF BINARY as bytes and takes bytes back.
  ['geotini_decode_value', 'b BINARY', 'VARCHAR', 'def run(b):\n    return json.dumps(geotini.decode_value(b, **READ), separators=(",", ":"))'],
  ['geotini_to_geography_value', 'b BINARY', 'GEOGRAPHY', 'def run(b):\n    return sphere_geometry(geotini.decode_value(b, **READ))'],
  ['geotini_encode_value', 'geojson VARIANT, decimals NUMBER', 'BINARY', 'def run(geojson, decimals):\n    g = json.loads(geojson) if isinstance(geojson, str) else geojson\n    return geotini.encode_value(g, precision=decimals, favor="size")'],
  ['geotini_from_geography_value', 'g GEOGRAPHY, decimals NUMBER', 'BINARY', 'def run(g, decimals):\n    return geotini.encode_value(g, precision=decimals, favor="size")'],
  ['geotini_canonical_value', 'b BINARY, decimals NUMBER', 'BINARY', 'def run(b, decimals):\n    return geotini.canonical_value(b, to={"precision": decimals}, **READ)'],
  ['geotini_to_value', 's VARCHAR', 'BINARY', 'def run(s):\n    return geotini.to_value(s, **READ)'],
  ['geotini_from_value', 'b BINARY', 'VARCHAR', 'def run(b):\n    return geotini.from_value(b, **READ)'],
  ['geotini_error_value', 'b BINARY', 'VARCHAR', 'def run(b):\n    try:\n        geotini.decode_value(b, **READ)\n    except geotini.GeotiniError as e:\n        return e.code\n    return None'],
];

function snowflakePython(o) {
  const name = (f) => (o.schema ? `${o.schema}.${f}` : f);
  const py = (v) => (v === undefined ? 'None' : v === Infinity ? 'float("inf")' : String(v));
  const read = `READ = {"checksum": ${o.checksum ? 'True' : 'False'}, "max_length": ${py(o.maxLength)}, "max_positions": ${py(o.maxPositions)}}`;
  let sql = header(o, `Snowflake, Python UDFs over the pure Python package in ${o.stage}/geotini.zip`);
  sql += `-- Upload the package first, from the folder geotini.zip is in:\n--   PUT file://geotini.zip ${o.stage} AUTO_COMPRESS = FALSE OVERWRITE = TRUE;\n\n`;
  for (const [f, args, ret, handler] of PY_FUNCTIONS) {
    sql += `CREATE OR REPLACE FUNCTION ${name(f)}(${args})\nRETURNS ${ret}\nLANGUAGE PYTHON\nRUNTIME_VERSION = '${o.runtime}'\nIMPORTS = ('${o.stage}/geotini.zip')\nHANDLER = 'run'\nRETURNS NULL ON NULL INPUT\nIMMUTABLE\nAS $$\nimport json\nimport geotini\nfrom geotini._geoindex import sphere_geometry\n${read}\n\n${handler}\n$$;\n\n`;
  }
  return sql;
}

function header(o, what) {
  const read = [o.checksum && 'a check required', o.maxLength !== undefined && `maxLength ${o.maxLength}`, o.maxPositions !== undefined && `maxPositions ${o.maxPositions}`].filter(Boolean);
  return `-- geotini for ${what}.\n-- Made by integrations/udf/build.mjs from the geotini repository; decoding with ${read.length ? read.join(', ') : 'the default limits'}.\n\n`;
}

// A zip of files, deflated, without a library.
function zip(files) {
  const table = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc = (b) => {
    let c = -1;
    for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const local = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = deflateRawSync(data, { level: 9 }), sum = crc(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); // 1980-01-01, so the zip is the same on every build
    h.writeUInt32LE(sum, 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, n, z);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(sum, 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + z.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

// The pure package: the codec and the index geometry, no adapters, no compiled module.
export const PY_FILES = ['__init__.py', '_pure.py', '_dec.py', '_enc.py', '_ref.py', '_error.py', '_geoindex.py'];

export async function buildAll(o) {
  const fast = await bundle('fast', o, '__geotiniApi'), ref = await bundle('reference', o, '__geotiniApi');
  const out = {
    'bigquery/geotini-udf.js': `${fast.replace(/^var __geotiniApi=/, 'var geotini=')}\n`,
    'bigquery/geotini-library.sql': bigquery(o, '', true),
    'bigquery/geotini-inline.sql': bigquery(o, once(ref, '__geotiniApi'), false),
    'snowflake/geotini.sql': snowflake(o, once(fast, '__geotiniApi')),
    'snowflake/geotini-python.sql': snowflakePython(o),
  };
  if (!out['bigquery/geotini-udf.js'].startsWith('var geotini=')) throw new Error('unexpected bundle shape');
  const pkg = join(repo, 'src', 'python', 'geotini');
  out['snowflake/geotini.zip'] = zip([...PY_FILES.map((f) => [`geotini/${f}`, readFileSync(join(pkg, f))]), ['geotini/LICENSE', readFileSync(join(repo, 'LICENSE'))]]);
  for (const [f, data] of Object.entries(out)) {
    mkdirSync(join(o.out, f, '..'), { recursive: true });
    writeFileSync(join(o.out, f), data);
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = parseArgs(process.argv.slice(2));
  const out = await buildAll(o);
  for (const [f, data] of Object.entries(out)) console.log(`${f}: ${data.length.toLocaleString('en')} bytes`);
}
