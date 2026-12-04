"""Snowflake's Python UDFs, outside Snowflake: the handlers of
snowflake/geotini-python.sql run with geotini imported from
snowflake/geotini.zip and nothing else, the way IMPORTS puts the zip on a
UDF's path, and must give what the JavaScript UDFs give on every vector
(dist/udf-expected.json, which test.mjs writes).

    node integrations/udf/build.mjs && node --test integrations/udf/test.mjs
    python -I integrations/udf/test_python.py integrations/dist

-I keeps the source tree and PYTHONPATH off the path, so only the zip can
provide geotini. Snowflake passes NUMBER as int, VARCHAR as str, and
VARIANT and GEOGRAPHY as GeoJSON dicts, as below.
"""

import binascii
import json
import os
import re
import sys


def main(dist):
    zip_path = os.path.abspath(os.path.join(dist, 'snowflake', 'geotini.zip'))
    sys.path.insert(0, zip_path)
    import geotini
    assert geotini.__file__.startswith(zip_path), geotini.__file__
    assert geotini.implementation == 'pure', geotini.implementation
    with open(os.path.join(dist, 'snowflake', 'geotini-python.sql')) as fh:
        sql = fh.read()
    handlers = {}
    for name, body in re.findall(r"CREATE OR REPLACE FUNCTION (\w+)\(.*?\)\n[\s\S]*?AS \$\$\n([\s\S]*?)\n\$\$;", sql):
        ns = {}
        exec(compile(body, name, 'exec'), ns)
        handlers[name] = ns['run']
    assert sorted(handlers) == ['geotini_canonical', 'geotini_canonical_value', 'geotini_decode',
                                'geotini_decode_value', 'geotini_encode', 'geotini_encode_value', 'geotini_error',
                                'geotini_error_value', 'geotini_from_geography', 'geotini_from_geography_value',
                                'geotini_from_value', 'geotini_to_geography', 'geotini_to_geography_value',
                                'geotini_to_value'], sorted(handlers)
    with open(os.path.join(dist, 'udf-expected.json')) as fh:
        expected = json.load(fh)
    n = {'decode': 0, 'error': 0, 'encode': 0, 'value': 0, 'value_error': 0}
    for row in expected:
        if 'binary' in row and 'decode' in row:
            # Snowflake hands BINARY to a Python UDF as bytes, and takes bytes back.
            v = binascii.unhexlify(row['binary'])
            assert json.loads(handlers['geotini_decode_value'](v)) == row['decode'], row['binary']
            g = handlers['geotini_to_geography_value'](v)
            assert g == (None if row['geography'] is None else json.loads(row['geography'])), row['binary']
            assert handlers['geotini_error_value'](v) is None
            assert handlers['geotini_from_value'](v) == row['string']
            assert handlers['geotini_to_value'](row['string']) == v
            if 'canonicalValue6' in row:
                assert handlers['geotini_canonical_value'](v, 6) == binascii.unhexlify(row['canonicalValue6'])
            n['value'] += 1
        if 'string' not in row and 'error' in row:
            v = binascii.unhexlify(row['binary'])
            assert handlers['geotini_error_value'](v) == row['error'], row['binary']
            n['value_error'] += 1
        elif 'decode' in row:
            s = row['string']
            assert json.loads(handlers['geotini_decode'](s)) == row['decode'], s
            g = handlers['geotini_to_geography'](s)
            assert g == (None if row['geography'] is None else json.loads(row['geography'])), s
            assert handlers['geotini_error'](s) is None, s
            if isinstance(row['canonical6'], str):
                assert handlers['geotini_canonical'](s, 6) == row['canonical6'], s
            else:
                try:
                    handlers['geotini_canonical'](s, 6)
                except ValueError:
                    pass
                else:
                    raise AssertionError('canonical should refuse ' + s)
            n['decode'] += 1
        elif 'error' in row:
            assert handlers['geotini_error'](row['string']) == row['error'], row['string']
            n['error'] += 1
        else:
            got = handlers['geotini_encode'](json.dumps(row['input']), row['precision'])
            assert got == row['encode'], row['encode']
            assert handlers['geotini_encode'](row['input'], row['precision']) == row['encode'], row['encode']
            if 'binary' in row:
                v = binascii.unhexlify(row['binary'])
                assert handlers['geotini_encode_value'](json.dumps(row['input']), row['precision']) == v
                assert handlers['geotini_encode_value'](row['input'], row['precision']) == v
            n['encode'] += 1
    # from GEOGRAPHY: a dict in, the canonical string out
    g = {'type': 'Point', 'coordinates': [13.40495, 52.52001]}
    assert handlers['geotini_from_geography'](g, 5) == geotini.encode(g, favor='size')
    assert handlers['geotini_from_geography_value'](g, 5) == geotini.encode_value(g, favor='size')
    print('Python UDFs from the zip agree with the JavaScript ones: %(decode)d decode vectors, %(encode)d encode, '
          '%(error)d invalid; %(value)d values, %(value_error)d refused values' % n)


if __name__ == '__main__':
    main(sys.argv[1])
