// Serves dist/ the way GitHub Pages does: under the base path, gzipped, as
// static files. The tests and the perf script run against this and not
// against `vite preview`, which doesn't compress, so load times measured
// here are close to the real ones.
//
//   node scripts/serve.mjs            http://localhost:4173/geotini/
//   PORT=5000 SITE_BASE=/ node scripts/serve.mjs

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const base = process.env.SITE_BASE ?? '/geotini/';
const port = Number(process.env.PORT ?? 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
};

const cache = new Map();

// Keyed by modification time too, so a rebuild is served without a restart.
async function load(path, mtime) {
  let hit = cache.get(path);
  if (hit?.mtime !== mtime) {
    const raw = await readFile(path);
    const type = TYPES[extname(path)] ?? 'application/octet-stream';
    const text = /^text\/|javascript|json|svg/.test(type);
    hit = { type, body: text ? gzipSync(raw) : raw, gzip: text, mtime };
    cache.set(path, hit);
  }
  return hit;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith(base)) {
    // The root leads to the site, for a person who typed the port alone.
    // Anything else outside the base isn't ours, as on Pages: /robots.txt
    // there is the host's, not this repository's.
    if (url.pathname === '/') res.writeHead(302, { location: base }).end();
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  let rel = decodeURIComponent(url.pathname.slice(base.length));
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const path = normalize(join(dist, rel));
  if (!path.startsWith(dist) && path + sep !== dist) {
    res.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('not a file');
    const { type, body, gzip } = await load(path, info.mtimeMs);
    const headers = { 'content-type': type, 'content-length': body.length };
    if (gzip) headers['content-encoding'] = 'gzip';
    // Hashed files never change; the page itself is always asked for again.
    headers['cache-control'] = rel.startsWith('assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    res.writeHead(200, headers).end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
});

server.listen(port, () => {
  console.log(`http://localhost:${port}${base}`);
});
