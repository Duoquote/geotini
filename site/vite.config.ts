import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The base path the site is served under. GitHub Pages serves the repository
// at /geotini/; a custom domain would build with SITE_BASE=/.
const base = process.env.SITE_BASE ?? '/geotini/';

export default defineConfig({
  base,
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
