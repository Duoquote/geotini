// The fast string-to-bytes routes stay on. geotini.js checks each native
// route once when it loads and falls back to a portable loop when a check
// fails, so a bug in the check costs speed without failing any other test:
// a ReferenceError in it once turned every route off and long strings
// decoded 15 to 23% slower on V8. Here, a long string must go through one of
// the native methods on every runtime that has one.
import { test, ok } from './lib.js';
import * as Fast from '../src/geotini.js';

test('decoding a long string uses a native route where the runtime has one', () => {
  const targets = [globalThis.Buffer?.prototype, Uint8Array.prototype].filter(Boolean);
  const names = ['utf8Write', 'base64urlWrite', 'setFromBase64'];
  const calls = {}, restore = [];
  for (const t of targets) {
    for (const name of names) {
      const fn = Object.prototype.hasOwnProperty.call(t, name) ? t[name] : null;
      if (typeof fn !== 'function') continue;
      t[name] = function (...args) {
        calls[name] = (calls[name] || 0) + 1;
        return fn.apply(this, args);
      };
      restore.push(() => (t[name] = fn));
    }
  }
  try {
    if (!restore.length) return; // no native route on this runtime
    const line = Array.from({ length: 400 }, (_, i) => [i * 0.0013, Math.sin(i) * 0.01]);
    const s = Fast.encodeLine(line, 6);
    ok(s.length > 400, 'the string is long enough for every route');
    Fast.decodeLine(s);
    Fast.decode(s);
    ok(Object.keys(calls).length > 0, `no native route was used (patched: ${names.filter((n) => targets.some((t) => Object.prototype.hasOwnProperty.call(t, n)))})`);
  } finally {
    for (const r of restore) r();
  }
});
