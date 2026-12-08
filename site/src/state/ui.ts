// State of the shell itself: the theme, the screen size and the bottom sheet.

import { effect, signal } from '@preact/signals';
import type { Colors, MapEngine } from '../map/engine.ts';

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
    ?.setAttribute('content', t === 'dark' ? '#1b2238' : '#fffdf8');
});

export function toggleTheme(): void {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, theme.value);
  } catch {
    // Private mode or storage turned off: the choice lasts for this visit.
  }
}

/**
 * True when the page was opened as an embed, `embed=1` in its fragment:
 * the map and the string, and nothing to edit with. index.html has set it
 * before the first paint.
 */
export const embedded = 'embed' in document.documentElement.dataset;

/** True while the dialog of Share is open. */
export const sharing = signal(false);

/** The map, once it is there: the drawing tools work on it. */
export const mapEngine = signal<MapEngine | null>(null);

/**
 * The colors of the data on the map are the theme's, read from the tokens
 * so there is one place to change them.
 */
export function mapColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string): string => style.getPropertyValue(name).trim();
  return { data: token('--data'), selected: token('--data-selected'), halo: token('--bg') };
}

// The same as the media queries of the stylesheets: below 720 px of width
// the panel is a bottom sheet when the screen is upright, and below 560 px
// either way. A phone on its side is 568 to 930 px wide and under 430 px
// high, and a sheet at half of that is two lines of the panel. So there the
// panel is beside the map, as on a tablet.
export const PHONE = '(max-width: 559px), (max-width: 719px) and (orientation: portrait)';
const phoneQuery = matchMedia(PHONE);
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

/** True while an on-screen keyboard has taken part of the screen. */
export const keyboard = signal(false);

// An on-screen keyboard shrinks the visual viewport but, on iOS, not the
// layout viewport. The app's height follows the visual one.
const vv = window.visualViewport;
if (vv) {
  // The height without a keyboard, for the width the screen has now.
  let tallest = 0;
  let width = 0;
  const sync = (): void => {
    const root = document.documentElement.style;
    // A pinch zoom of the page shrinks the visual viewport too. That isn't a
    // keyboard, so leave the layout alone.
    if (vv.scale !== 1) {
      root.removeProperty('--vvh');
      return;
    }
    root.setProperty('--vvh', `${Math.round(vv.height)}px`);
    // Turned on its side, the screen has another height to compare with.
    if (vv.width !== width) tallest = 0;
    width = vv.width;
    tallest = Math.max(tallest, vv.height);
    // A keyboard takes a third of a screen. A browser's bar that hides on
    // the way down takes 60 px or so.
    keyboard.value = tallest - vv.height > 150;
    // iOS also moves the page up under a keyboard, though the page can't
    // scroll, and leaves it there. The app is as high as what shows, so
    // its place is the top.
    if (vv.offsetTop > 0) window.scrollTo(0, 0);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
}
