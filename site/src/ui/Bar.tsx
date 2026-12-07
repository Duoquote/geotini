import type { JSX } from 'preact';
import { theme, toggleTheme } from '../state/ui.ts';
import { Icon } from './Icon.tsx';

const REPO = 'https://github.com/Duoquote/geotini';

export function Bar(): JSX.Element {
  const dark = theme.value === 'dark';
  return (
    <header class="bar">
      <a class="brand" href={REPO} aria-label="geotini on GitHub">
        <span class="brand__mark">
          <Icon name="mark" size={22} />
        </span>
        <span class="brand__name">geotini</span>
        <span class="brand__what">playground</span>
      </a>
      <a class="icon-button" href={REPO} aria-label="Source on GitHub" title="Source on GitHub">
        <Icon name="github" size={18} />
      </a>
      <button
        class="icon-button"
        type="button"
        onClick={toggleTheme}
        aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'}
        title={dark ? 'Light theme' : 'Dark theme'}
      >
        <Icon name={dark ? 'sun' : 'moon'} size={18} />
      </button>
    </header>
  );
}
