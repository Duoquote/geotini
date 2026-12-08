// Code that decodes a string, and encodes its geometry again at the
// options, in each language geotini is written in. Every call is the one
// that implementation's README has (src/<language>/README.md), and
// tests/unit/snippets.test.ts runs the JavaScript and the Python.
//
// A snippet decodes and then encodes what it decoded. That keeps it short
// for a geometry of any size, where a geometry written out in each
// language's own types would not be.

import type { Check, Encoder, Options } from '../data/options.ts';

export interface SnippetInput {
  /** The string that is decoded. */
  string: string;
  /**
   * What the playground's own codec writes for the string's geometry at the
   * options. Null when the encoder refuses it there.
   */
  encoded: string | null;
  options: Pick<Options, 'precision' | 'zPrecision' | 'mPrecision' | 'check' | 'encoder'>;
  /** What the string decodes to: a geometry type, and how many positions. */
  type: string;
  positions: number;
}

export interface Snippet {
  id: string;
  label: string;
  /** How to get the library, and what language those lines are. */
  install: string;
  code: string;
  /** The implementation's README. */
  docs: string;
}

/**
 * The versions the install lines name. Each is the one its README names:
 * tests/unit/snippets.test.ts reads the READMEs and fails when they move on.
 */
export const VERSIONS = {
  java: '0.1.0',
  c: '0.1.0',
  postgres: '0.1.1',
  sqlite: '0.1.0',
  duckdb: '0.1.0',
  duckdbFor: '2.0.1',
};

const REPO = 'https://github.com/Duoquote/geotini';
const docs = (folder: string): string => `${REPO}/tree/main/src/${folder}#readme`;
const release = (tag: string): string => `${REPO}/releases/tag/${tag}`;

/** A long string in a comment: its start. */
const short = (s: string): string => (s.length > 48 ? `${s.slice(0, 44)}...` : s);

const plural = (n: number): string => `${n.toLocaleString('en-US')} position${n === 1 ? '' : 's'}`;

// Each language's way to say the options. Precision is always said: its
// default is 5 everywhere but in Go, where it is 0.

interface Said {
  precision: number;
  z: number | null;
  m: number | null;
  check: Check;
  encoder: Encoder;
}

const said = (o: SnippetInput['options']): Said => ({
  precision: o.precision,
  z: o.zPrecision,
  m: o.mPrecision,
  check: o.check,
  encoder: o.encoder,
});

function js(o: Said): string {
  const parts = [`precision: ${o.precision}`];
  if (o.z !== null) parts.push(`zPrecision: ${o.z}`);
  if (o.m !== null) parts.push(`mPrecision: ${o.m}`);
  if (o.check !== 'none') parts.push(`checksum: ${o.check === 'full' ? 'true' : "'short'"}`);
  if (o.encoder !== 'default') parts.push(`favor: '${o.encoder}'`);
  return `{ ${parts.join(', ')} }`;
}

function python(o: Said): string {
  const parts = [`precision=${o.precision}`];
  if (o.z !== null) parts.push(`z_precision=${o.z}`);
  if (o.m !== null) parts.push(`m_precision=${o.m}`);
  if (o.check !== 'none') parts.push(`checksum=${o.check === 'full' ? 'True' : "'short'"}`);
  if (o.encoder !== 'default') parts.push(`favor='${o.encoder}'`);
  return parts.join(', ');
}

function rust(o: Said): string {
  let text = `Options::precision(${o.precision})`;
  if (o.z !== null) text += `.with_z_precision(${o.z})`;
  if (o.m !== null) text += `.with_m_precision(${o.m})`;
  if (o.check !== 'none') text += `.with_checksum(Checksum::${o.check === 'full' ? 'Full' : 'Short'})`; // prettier-ignore
  if (o.encoder !== 'default') text += `.with_favor(Favor::${o.encoder === 'size' ? 'Size' : 'Speed'})`; // prettier-ignore
  return text;
}

function go(o: Said): string {
  const parts = [`Precision: ${o.precision}`];
  if (o.z !== null) parts.push(`ZPrecision: geotini.Prec(${o.z})`);
  if (o.m !== null) parts.push(`MPrecision: geotini.Prec(${o.m})`);
  if (o.check !== 'none') parts.push(`Checksum: geotini.Checksum${o.check === 'full' ? 'Full' : 'Short'}`); // prettier-ignore
  if (o.encoder !== 'default') parts.push(`Favor: geotini.Favor${o.encoder === 'size' ? 'Size' : 'Speed'}`); // prettier-ignore
  return `geotini.Options{${parts.join(', ')}}`;
}

function java(o: Said): string {
  let text = `Options.builder().precision(${o.precision})`;
  if (o.z !== null) text += `.zPrecision(${o.z})`;
  if (o.m !== null) text += `.mPrecision(${o.m})`;
  if (o.check !== 'none') text += `.checksum(Checksum.${o.check.toUpperCase()})`;
  if (o.encoder !== 'default') text += `.favor(Favor.${o.encoder.toUpperCase()})`;
  return `${text}.build()`;
}

function c(o: Said): string {
  const lines = [`    options.precision = ${o.precision};`];
  if (o.z !== null) lines.push(`    options.z_precision = ${o.z};`);
  if (o.m !== null) lines.push(`    options.m_precision = ${o.m};`);
  if (o.check !== 'none') lines.push(`    options.checksum = GEOTINI_CHECKSUM_${o.check.toUpperCase()};`); // prettier-ignore
  if (o.encoder !== 'default') lines.push(`    options.favor = GEOTINI_FAVOR_${o.encoder.toUpperCase()};`); // prettier-ignore
  return lines.join('\n');
}

/** SQL with named arguments: `=>` in PostgreSQL, `:=` in DuckDB. */
function named(o: Said, arrow: string, precision: string): string {
  const parts = [`${precision} ${arrow} ${o.precision}`];
  if (o.z !== null) parts.push(`z_precision ${arrow} ${o.z}`);
  if (o.m !== null) parts.push(`m_precision ${arrow} ${o.m}`);
  if (o.check !== 'none') parts.push(`checksum ${arrow} '${o.check}'`);
  if (o.encoder !== 'default') parts.push(`favor ${arrow} '${o.encoder}'`);
  return parts.join(', ');
}

/** SQLite has no named arguments: they go by place, NULL for a default, up to the last one that is set. */
function positional(o: Said): string {
  const args = [
    String(o.precision),
    o.z === null ? 'NULL' : String(o.z),
    o.m === null ? 'NULL' : String(o.m),
    o.check === 'none' ? 'NULL' : `'${o.check}'`,
    o.encoder === 'default' ? 'NULL' : `'${o.encoder}'`,
  ];
  while (args[args.length - 1] === 'NULL') args.pop();
  return args.join(', ');
}

/** The snippets for one string, in the order the languages are listed in the repository. */
export function snippets(input: SnippetInput): Snippet[] {
  const { string: s, encoded } = input;
  const o = said(input.options);
  const members = input.type === 'GeometryCollection' ? 'geometries' : 'coordinates';
  const what = `${input.type}, ${plural(input.positions)}`;
  // The canonical encoder writes the same string everywhere. The other two
  // write what the JavaScript ones do today, and that isn't promised.
  const same = o.encoder === 'size' && encoded !== null;
  const again = encoded === null ? '' : short(encoded);
  const v = VERSIONS;

  return [
    {
      id: 'js',
      label: 'JavaScript',
      install: 'npm i @duoquote/geotini',
      code: `import { decode, encode } from '@duoquote/geotini';

const geometry = decode('${s}');
// { type: '${input.type}', ${members}: [...] }: ${plural(input.positions)}

const string = encode(geometry, ${js(o)});
${encoded === null ? '// throws: the geometry does not fit these options' : `// '${again}'`}
`,
      docs: docs('js'),
    },
    {
      id: 'python',
      label: 'Python',
      install: 'pip install geotini',
      code: `import geotini

geometry = geotini.decode('${s}')
# {'type': '${input.type}', '${members}': [...]}: ${plural(input.positions)}

string = geotini.encode(geometry, ${python(o)})
${same ? `# '${again}'` : '# a string that decodes to the same geometry'}
`,
      docs: docs('python'),
    },
    {
      id: 'rust',
      label: 'Rust',
      install: 'cargo add geotini',
      code: `use geotini::{decode, encode, ${[o.check !== 'none' && 'Checksum', o.encoder !== 'default' && 'Favor', 'Options'].filter(Boolean).join(', ')}};

fn main() -> Result<(), geotini::Error> {
    // A ${what}.
    let geometry = decode("${s}")?;
    println!("{geometry:?}");

    let options = ${rust(o)};
    let string = encode(&geometry, &options)?;
    println!("{string}");${same ? ` // ${again}` : ''}
    Ok(())
}
`,
      docs: docs('rust'),
    },
    {
      id: 'go',
      label: 'Go',
      install: 'go get github.com/duoquote/geotini/src/go',
      code: `package main

import (
	"fmt"
	"log"

	geotini "github.com/duoquote/geotini/src/go"
)

func main() {
	// A ${what}.
	geometry, err := geotini.Decode("${s}")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("%#v\\n", geometry)

	s, err := geotini.Encode(geometry, ${go(o)})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(s)${same ? ` // ${again}` : ''}
}
`,
      docs: docs('go'),
    },
    {
      id: 'java',
      label: 'Java',
      install: `<dependency>
  <groupId>io.github.duoquote</groupId>
  <artifactId>geotini</artifactId>
  <version>${v.java}</version>
</dependency>`,
      code: `import io.github.duoquote.geotini.*;

public class Example {
  public static void main(String[] args) {
    // A ${what}. Printed, it's GeoJSON.
    Geometry geometry = Geotini.decode("${s}");
    System.out.println(geometry);

    Options options = ${java(o)};
    String string = Geotini.encode(geometry, options);
    System.out.println(string);${same ? ` // ${again}` : ''}
  }
}
`,
      docs: docs('java'),
    },
    {
      id: 'c',
      label: 'C',
      install: `# libgeotini ${v.c}, built for each platform:
# ${release(`c-v${v.c}`)}
cc -std=c99 main.c $(pkg-config --cflags --libs geotini)`,
      code: `#include <stdio.h>
#include <geotini.h>

int main(void) {
    char *json = NULL, *string = NULL;

    /* A ${what}, as GeoJSON text. */
    geotini_status r = geotini_decode_geojson(
        "${s}", GEOTINI_NUL_TERMINATED, &json, NULL);
    if (r != GEOTINI_OK) {
        fprintf(stderr, "%s\\n", geotini_error_name(r));
        return 1;
    }
    printf("%s\\n", json);

    geotini_options options;
    geotini_options_init(&options);
${c(o)}
    r = geotini_encode_geojson(json, GEOTINI_NUL_TERMINATED, &options, &string, NULL);
    if (r == GEOTINI_OK) printf("%s\\n", string);${same ? ` /* ${again} */` : ''}

    geotini_free_string(json);
    geotini_free_string(string);
    return r == GEOTINI_OK ? 0 : 1;
}
`,
      docs: docs('c'),
    },
    {
      id: 'postgres',
      label: 'PostgreSQL',
      install: `-- The extension, ${v.postgres}: a package from
-- ${release(`postgres-v${v.postgres}`)}
-- or \`pgxn install geotini\`. Then, in each database:
CREATE EXTENSION geotini;
-- Where extensions can't be installed, run plpgsql/geotini.sql instead.`,
      code: `-- A ${what}, as jsonb.
SELECT geotini.geotini_decode('${s}');

SELECT geotini.geotini_encode(
  geotini.geotini_decode('${s}'),
  ${named(o, '=>', '"precision"')});
${same ? `-- ${again}` : '-- a string that decodes to the same geometry'}
`,
      docs: docs('postgres'),
    },
    {
      id: 'sqlite',
      label: 'SQLite',
      install: `-- The extension, ${v.sqlite}, built for each platform:
-- ${release(`sqlite-v${v.sqlite}`)}
.load ./geotini`,
      code: `-- A ${what}, as GeoJSON text.
SELECT geotini_decode('${s}');

-- The options go by place: precision, z_precision, m_precision, checksum, favor.
SELECT geotini_encode(geotini_decode('${s}'), ${positional(o)});
${same ? `-- ${again}` : '-- a string that decodes to the same geometry'}
`,
      docs: docs('sqlite'),
    },
    {
      id: 'duckdb',
      label: 'DuckDB',
      install: `-- The extension, ${v.duckdb}, for DuckDB ${v.duckdbFor}:
-- ${release(`duckdb-v${v.duckdb}`)}
-- It isn't signed, so start DuckDB with -unsigned.
LOAD 'geotini.duckdb_extension';`,
      code: `-- A ${what}, as GeoJSON text.
SELECT geotini_decode('${s}');

SELECT geotini_encode(
  geotini_decode('${s}'),
  ${named(o, ':=', 'precision')});
${same ? `-- ${again}` : '-- a string that decodes to the same geometry'}
`,
      docs: docs('duckdb'),
    },
  ];
}
