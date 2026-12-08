// The code the Share dialog shows. The JavaScript is run here against the
// codec in the repository, and the Python against the package in
// src/python when the machine has a Python. For the other languages the
// test holds each call to the one its README has, and the versions in the
// install lines to the ones the READMEs name.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Geometry } from 'geotini';
import { DEFAULTS, encodeOptions, type Options } from '../../src/data/options.ts';
import { VERSIONS, snippets, type SnippetInput } from '../../src/share/snippets.ts';
import { codec } from './helpers.ts';

const ROOT = new URL('../../../', import.meta.url);
const CODEC = new URL('src/js/src/geotini.js', ROOT).href;

const BUILDING: Geometry = {
  type: 'Polygon',
  coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]], // prettier-ignore
};
const TRACK: Geometry = {
  type: 'LineString',
  coordinates: [[7.65861, 45.97637, 4478.2, 1700000000], [7.66379, 45.98064, 4460.5, 1700000060], [7.667, 45.984, 4441, 1700000120]], // prettier-ignore
};
const MIXED: Geometry = {
  type: 'GeometryCollection',
  geometries: [{ type: 'Point', coordinates: [13.40495, 52.52001] }, { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] }], // prettier-ignore
};

const positions = (g: Geometry): number =>
  JSON.stringify(g).match(/\[-?[\d.e+-]+(?:,-?[\d.e+-]+)+\]/g)?.length ?? 0;

/** What the dialog gives the snippets for a geometry shown at some options. */
function inputFor(g: Geometry, options: Options, given?: string): SnippetInput {
  const string = given ?? codec.encode(g, encodeOptions(options));
  return {
    string,
    encoded: codec.encode(codec.decode(string), encodeOptions(options)),
    options,
    type: g.type,
    positions: positions(g),
  };
}

const CASES: [name: string, input: SnippetInput][] = [
  ['the building at the defaults', inputFor(BUILDING, DEFAULTS)],
  ['a short check and the size encoder', inputFor(BUILDING, { ...DEFAULTS, precision: 7, check: 'short', encoder: 'size' })], // prettier-ignore
  ['a full check and the speed encoder', inputFor(BUILDING, { ...DEFAULTS, precision: 5, check: 'full', encoder: 'speed' })], // prettier-ignore
  ['Z and M with their own precisions', inputFor(TRACK, { ...DEFAULTS, zPrecision: 1, mPrecision: 0 })], // prettier-ignore
  ['a collection', inputFor(MIXED, { ...DEFAULTS, precision: 4, encoder: 'size' })],
  // A string pasted at precision 5 with a check, in a playground set to 6.
  ['a string given at other settings', inputFor(BUILDING, DEFAULTS, codec.encode(BUILDING, { precision: 5, checksum: true }))], // prettier-ignore
];

const of = (input: SnippetInput, id: string) => {
  const snippet = snippets(input).find((s) => s.id === id);
  assert.ok(snippet, id);
  return snippet;
};

test('there is a snippet for each implementation, in the order of the repository', () => {
  assert.deepEqual(
    snippets(CASES[0]![1]).map((s) => s.label),
    ['JavaScript', 'Python', 'Rust', 'Go', 'Java', 'C', 'PostgreSQL', 'SQLite', 'DuckDB'],
  );
  for (const s of snippets(CASES[0]![1])) {
    assert.ok(s.install.length > 0 && s.code.endsWith('\n'));
    assert.match(s.docs, /^https:\/\/github\.com\/Duoquote\/geotini\/tree\/main\/src\/\w+#readme$/);
    // No tab but in Go, where gofmt wants them, and no line of nothing but spaces.
    if (s.id !== 'go') assert.ok(!s.code.includes('\t'), s.id);
    assert.ok(!/[ \t]\n/.test(s.code), s.id);
  }
});

test('the JavaScript runs, and gives the geometry and the string it says', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'geotini-snippet-'));
  try {
    let n = 0;
    for (const [name, input] of CASES) {
      const { code, install } = of(input, 'js');
      assert.equal(install, 'npm i @duoquote/geotini');
      // The package is the codec of the repository, under its name on npm.
      assert.ok(code.includes("from '@duoquote/geotini';"));
      const file = join(dir, `snippet-${n++}.mjs`);
      await writeFile(
        file,
        `${code.replace("'@duoquote/geotini'", JSON.stringify(CODEC))}\nexport { geometry, string };\n`,
      );
      const ran = (await import(pathToFileURL(file).href)) as {
        geometry: Geometry;
        string: string;
      };
      assert.deepEqual(ran.geometry, codec.decode(input.string), name);
      assert.equal(ran.string, input.encoded, name);
      // The comments say what came out.
      assert.ok(code.includes(`// { type: '${input.type}', `), name);
      assert.ok(code.includes(`// '${input.encoded}'`), name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a string of a document written at the options encodes to itself again', () => {
  // What makes "the same string" true in the comments: decoding and
  // encoding at the same options is the identity, with every encoder.
  for (const g of [BUILDING, TRACK, MIXED]) {
    for (const encoder of ['default', 'speed', 'size'] as const) {
      const input = inputFor(g, { ...DEFAULTS, mPrecision: 0, encoder });
      assert.equal(input.encoded, input.string);
    }
  }
});

/** A Python 3 on this machine, or null. */
function python(): string[] | null {
  for (const command of [['python3'], ['python'], ['py', '-3']]) {
    const [exe = '', ...args] = command;
    const tried = spawnSync(exe, [...args, '-c', 'import sys; print(sys.version_info[0])'], {
      encoding: 'utf8',
    });
    if (tried.status === 0 && tried.stdout.trim() === '3') return command;
  }
  return null;
}

test('the Python runs against the package in src/python', (t) => {
  const command = python();
  if (!command) {
    t.skip('no Python 3 on this machine');
    return;
  }
  const [exe = '', ...args] = command;
  for (const [name, input] of CASES) {
    const { code, install } = of(input, 'python');
    assert.equal(install, 'pip install geotini');
    const ran = spawnSync(
      exe,
      [...args, '-c', `${code}\nimport json\nprint(json.dumps(geometry))\nprint(string)\n`],
      {
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: fileURLToPath(new URL('src/python', ROOT)) },
      },
    );
    assert.equal(ran.status, 0, `${name}: ${ran.stderr}`);
    const [geometry = '', string = ''] = ran.stdout.trim().split(/\r?\n/);
    assert.deepEqual(JSON.parse(geometry), codec.decode(input.string), name);
    // The same geometry, whatever the encoder chose. The canonical encoder
    // writes the same string in every language, and the snippet says so.
    assert.deepEqual(codec.decode(string), codec.decode(input.encoded ?? ''), name);
    if (input.options.encoder === 'size') {
      assert.equal(string, input.encoded, name);
      assert.ok(code.includes(`# '${input.encoded}'`), name);
    } else assert.ok(code.includes('# a string that decodes to the same geometry'), name);
  }
});

test('each language says the options the way its README does', () => {
  const all: Options = { ...DEFAULTS, precision: 7, zPrecision: 1, mPrecision: 0, check: 'short', encoder: 'size' }; // prettier-ignore
  const input = inputFor(TRACK, all);
  const s = input.string;
  const code = (id: string): string => of(input, id).code;
  assert.ok(code('js').includes(`encode(geometry, { precision: 7, zPrecision: 1, mPrecision: 0, checksum: 'short', favor: 'size' });`)); // prettier-ignore
  assert.ok(code('python').includes(`geotini.encode(geometry, precision=7, z_precision=1, m_precision=0, checksum='short', favor='size')`)); // prettier-ignore
  assert.ok(code('rust').includes('use geotini::{decode, encode, Checksum, Favor, Options};'));
  assert.ok(code('rust').includes('Options::precision(7).with_z_precision(1).with_m_precision(0).with_checksum(Checksum::Short).with_favor(Favor::Size);')); // prettier-ignore
  assert.ok(code('go').includes('geotini.Options{Precision: 7, ZPrecision: geotini.Prec(1), MPrecision: geotini.Prec(0), Checksum: geotini.ChecksumShort, Favor: geotini.FavorSize}')); // prettier-ignore
  assert.ok(code('java').includes('Options.builder().precision(7).zPrecision(1).mPrecision(0).checksum(Checksum.SHORT).favor(Favor.SIZE).build();')); // prettier-ignore
  for (const line of [
    'options.precision = 7;',
    'options.z_precision = 1;',
    'options.m_precision = 0;',
    'options.checksum = GEOTINI_CHECKSUM_SHORT;',
    'options.favor = GEOTINI_FAVOR_SIZE;',
  ]) {
    // prettier-ignore
    assert.ok(code('c').includes(`    ${line}\n`), line);
  }
  assert.ok(code('postgres').includes(`"precision" => 7, z_precision => 1, m_precision => 0, checksum => 'short', favor => 'size');`)); // prettier-ignore
  assert.ok(code('sqlite').includes(`geotini_encode(geotini_decode('${s}'), 7, 1, 0, 'short', 'size');`)); // prettier-ignore
  assert.ok(code('duckdb').includes(`precision := 7, z_precision := 1, m_precision := 0, checksum := 'short', favor := 'size');`)); // prettier-ignore
  // The canonical string is the same everywhere, so every language says it.
  for (const snippet of snippets(input)) assert.ok(snippet.code.includes(input.encoded ?? '-'), snippet.id); // prettier-ignore

  // The full check, and the options that are left as they are.
  const full = inputFor(BUILDING, { ...DEFAULTS, check: 'full', encoder: 'speed' });
  const fullCode = (id: string): string => of(full, id).code;
  assert.ok(fullCode('js').includes(`{ precision: 6, checksum: true, favor: 'speed' }`));
  assert.ok(fullCode('python').includes(`precision=6, checksum=True, favor='speed')`));
  assert.ok(fullCode('rust').includes('.with_checksum(Checksum::Full).with_favor(Favor::Speed);'));
  assert.ok(fullCode('go').includes('Checksum: geotini.ChecksumFull, Favor: geotini.FavorSpeed}'));
  assert.ok(fullCode('java').includes('.checksum(Checksum.FULL).favor(Favor.SPEED).build();'));
  assert.ok(fullCode('postgres').includes(`"precision" => 6, checksum => 'full', favor => 'speed');`)); // prettier-ignore
  // By place, a default before one that is set is NULL.
  assert.ok(fullCode('sqlite').includes(`, 6, NULL, NULL, 'full', 'speed');`));
  const plain = inputFor(BUILDING, DEFAULTS);
  assert.ok(of(plain, 'sqlite').code.includes(`geotini_encode(geotini_decode('${plain.string}'), 6);`)); // prettier-ignore
  assert.ok(of(plain, 'rust').code.includes('use geotini::{decode, encode, Options};'));
  assert.ok(of(plain, 'go').code.includes('geotini.Options{Precision: 6})'));
});

test('a geometry the encoder refuses at the options is said, not guessed', () => {
  const input: SnippetInput = { ...inputFor(BUILDING, DEFAULTS), encoded: null };
  assert.ok(of(input, 'js').code.includes('// throws: the geometry does not fit these options'));
});

test('the calls are the ones the READMEs have, and so are the versions', async () => {
  const readme = (folder: string): Promise<string> =>
    readFile(new URL(`src/${folder}/README.md`, ROOT), 'utf8');
  const input = CASES[0]![1];
  const [js, py, rust, go, java, c, postgres, sqlite, duckdb] = await Promise.all(
    ['js', 'python', 'rust', 'go', 'java', 'c', 'postgres', 'sqlite', 'duckdb'].map(readme),
  );
  const has = (text: string | undefined, part: string): void =>
    assert.ok(text?.includes(part), `the README no longer has: ${part}`);
  // Installing.
  has(js, 'npm i @duoquote/geotini');
  has(py, 'pip install geotini');
  has(rust, 'cargo add geotini');
  has(go, 'go get github.com/duoquote/geotini/src/go');
  has(java, `<groupId>io.github.duoquote</groupId>\n  <artifactId>geotini</artifactId>\n  <version>${VERSIONS.java}</version>`); // prettier-ignore
  assert.ok(of(input, 'java').install.includes(`<version>${VERSIONS.java}</version>`));
  has(c, `https://github.com/Duoquote/geotini/releases/tag/c-v${VERSIONS.c}`);
  has(c, 'cc -std=c99 main.c $(pkg-config --cflags --libs geotini)');
  has(postgres, `https://github.com/Duoquote/geotini/releases/tag/postgres-v${VERSIONS.postgres}`);
  has(postgres, 'CREATE EXTENSION geotini;');
  has(postgres, 'pgxn install');
  has(postgres, 'plpgsql/geotini.sql');
  has(sqlite, `https://github.com/Duoquote/geotini/releases/tag/sqlite-v${VERSIONS.sqlite}`);
  has(sqlite, '.load ./geotini');
  has(duckdb, `https://github.com/Duoquote/geotini/releases/tag/duckdb-v${VERSIONS.duckdb}`);
  has(duckdb, `geotini-duckdb-${VERSIONS.duckdb}-duckdb${VERSIONS.duckdbFor}-`);
  has(duckdb, "LOAD 'geotini.duckdb_extension';");
  has(duckdb, '-unsigned');
  // The calls.
  has(js, "import { encode, decode } from '@duoquote/geotini';");
  has(py, 'geotini.encode(track, precision=6, z_precision=1)');
  has(py, 'geotini.decode(s, checksum=True)');
  has(rust, 'Options::precision(6).with_z_precision(1)');
  has(rust, 'let polygon = decode("TKxjLqBqz8ABYgECRc8-ULQIUA").unwrap();');
  has(go, 'import geotini "github.com/duoquote/geotini/src/go"');
  has(go, 'g, err := geotini.Decode("TKxjLqBqz8ABYgECRc8-ULQIUA")');
  has(go, 'geotini.Options{Precision: 6, ZPrecision: geotini.Prec(1), Checksum: geotini.ChecksumFull}'); // prettier-ignore
  has(java, 'import io.github.duoquote.geotini.*;');
  has(java, 'Geometry g = Geotini.decode("TKxjLqBqz8AWAhCAYVzz5RyEHA");');
  has(java, 'Options.builder().precision(6).zPrecision(1).checksum(Checksum.SHORT).favor(Favor.SIZE).build();'); // prettier-ignore
  has(java, '`toString()` gives the geometry as GeoJSON');
  has(c, 'geotini_status r = geotini_encode_geojson(json, GEOTINI_NUL_TERMINATED, NULL, &s, NULL);'); // prettier-ignore
  has(c, 'r = geotini_decode_geojson(s, GEOTINI_NUL_TERMINATED, &back, NULL);');
  has(c, 'void geotini_options_init(geotini_options *options);');
  has(c, '`GEOTINI_CHECKSUM_FULL`');
  has(c, '`GEOTINI_FAVOR_SIZE`');
  has(postgres, "SELECT geotini.geotini_decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');");
  has(postgres, `"precision" => 7, m_precision => 0, checksum => 'full'`);
  has(sqlite, "SELECT geotini_decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');");
  has(sqlite, "`geotini_encode(g, 6, NULL, NULL, 'full')`");
  has(duckdb, "geotini_encode(geojson, precision := 6, checksum := 'full')");
  has(duckdb, 'SELECT geotini_decode(s)::JSON');
});
