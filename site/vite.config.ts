import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The base path the site is served under. GitHub Pages serves the repository
// at /geotini/; a custom domain would build with SITE_BASE=/.
const base = process.env.SITE_BASE ?? '/geotini/';
// Where it is served from, for the addresses a page has to name whole: its
// canonical link and the picture of a link to it. A custom domain would
// build with SITE_ORIGIN=https://geotini.example and SITE_BASE=/.
const origin = (process.env.SITE_ORIGIN ?? 'https://duoquote.github.io').replace(/\/+$/, '');

export default defineConfig({
  base,
  plugins: [
    {
      name: 'site-url',
      transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', origin + base),
    },
  ],
  resolve: {
    alias: {
      // The codec comes from the repository, never from npm, so the
      // playground always runs the code next to it.
      geotini: fileURLToPath(new URL('../src/js/src/geotini.js', import.meta.url)),
    },
  },
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'preact' },
  },
  worker: {
    // Module workers, so that each format's reader can be a chunk of its
    // own that the data worker imports when a file of that format arrives.
    format: 'es',
  },
  server: {
    // The alias above points outside site/.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
    // The size check reads the built files; Vite's own warning has one limit
    // for every chunk and the map chunk is always over it.
    chunkSizeWarningLimit: 1200,
  },
});
