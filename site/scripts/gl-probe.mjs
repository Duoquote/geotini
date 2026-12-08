// Here for one CI run: which way of starting Firefox on the Linux runner
// has WebGL. Prints one line per way. Taken out again with the fix.
import { firefox } from '@playwright/test';

const ways = [
  ['headless', true, {}],
  ['headless, forced', true, { 'webgl.force-enabled': true }],
  [
    'headless, forced, software',
    true,
    { 'webgl.force-enabled': true, 'gfx.webrender.software': true, 'layers.acceleration.disabled': true },
  ],
];
if (process.argv.includes('--headed')) {
  ways.push(['headed', false, {}], ['headed, forced', false, { 'webgl.force-enabled': true }]);
}

for (const [name, headless, firefoxUserPrefs] of ways) {
  let line;
  try {
    const browser = await firefox.launch({ headless, firefoxUserPrefs });
    const page = await browser.newPage();
    line = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      let why = '';
      canvas.addEventListener('webglcontextcreationerror', (e) => {
        why = e.statusMessage;
      });
      const out = [];
      for (const kind of ['webgl2', 'webgl']) {
        const gl = canvas.getContext(kind);
        if (!gl) {
          out.push(`${kind}: none (${why.slice(0, 300)})`);
          continue;
        }
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        out.push(`${kind}: ${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'yes'}`);
        break;
      }
      return out.join(' | ');
    });
    await browser.close();
  } catch (error) {
    line = `did not start: ${String(error).slice(0, 200)}`;
  }
  console.log(`${name}: ${line}`);
}
