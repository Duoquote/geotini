// State of the shell itself: the theme, the screen size and the bottom sheet.

import { effect, signal } from '@preact/signals';

export type Theme = 'light' | 'dark';

const THEME_KEY = 'geotini:theme';

// index.html has already set data-theme, before the first paint.
export const theme = signal<Theme>(
  document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
);

effect(() => {
  const t = theme.value;
  document.documentElement.dataset.theme = t;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', t === 'dark' ? '#16181d' : '#ffffff');
});

export function toggleTheme(): void {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, theme.value);
  } catch {
    // Private mode or storage turned off: the choice lasts for this visit.
  }
}

// The same breakpoint as app.css: below it the panel is a bottom sheet.
const phoneQuery = matchMedia('(max-width: 719px)');
export const isPhone = signal(phoneQuery.matches);
phoneQuery.addEventListener('change', (e) => {
  isPhone.value = e.matches;
});

/**
 * How many pixels of the map's bottom the sheet covers once it has settled.
 * The map pads its view by this, so a geometry is centered in what shows.
 * 0 on larger screens, where the panel is beside the map.
 */
export const mapCover = signal(0);

// An on-screen keyboard shrinks the visual viewport but, on iOS, not the
// layout viewport. The app's height follows the visual one.
const vv = window.visualViewport;
if (vv) {
  const sync = (): void => {
    const root = document.documentElement.style;
    // A pinch zoom of the page shrinks the visual viewport too. That isn't a
    // keyboard, so leave the layout alone.
    if (vv.scale === 1) root.setProperty('--vvh', `${Math.round(vv.height)}px`);
    else root.removeProperty('--vvh');
  };
  vv.addEventListener('resize', sync);
  sync();
}
