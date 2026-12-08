import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import { doc, openFiles } from '../state/store.ts';
import { sharing, theme, toggleTheme } from '../state/ui.ts';
import { Icon } from './Icon.tsx';
import { loadShare, wantFiles } from './lazy.ts';

const REPO = 'https://github.com/Duoquote/geotini';

export function Bar(): JSX.Element {
  const dark = theme.value === 'dark';
  const picker = useRef<HTMLInputElement>(null);
  return (
    <header class="bar">
      <a class="brand" href={REPO} aria-label="geotini playground, the source on GitHub">
        {/* The logo at 72 px, for screens that draw 24 px with two or three
            device pixels each. As WebP it is 3.6 kB where the 64 px PNG was
            8.6, and on the phone profile it shares the line with the data
            worker, so it is asked for last. */}
        <img
          class="brand__mark"
          src={`${import.meta.env.BASE_URL}logo.webp`}
          width={24}
          height={24}
          alt=""
          fetchpriority="low"
          decoding="async"
        />
        <span class="brand__name">geotini</span> <span class="brand__what">playground</span>
      </a>
      {/* No `accept`: the format is told from the content, and a phone's
          picker greys out files whose extension it doesn't know. */}
      <input
        ref={picker}
        class="sr-only"
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          openFiles([...(e.currentTarget.files ?? [])]);
          // So that picking the same file again is a change, too.
          e.currentTarget.value = '';
        }}
      />
      <button
        class="bar-button"
        type="button"
        title="Open a file. You can also drop one anywhere on the page."
        onClick={() => {
          // What reads the file comes while the picker is open.
          wantFiles();
          picker.current?.click();
        }}
      >
        <Icon name="open" size={16} />
        Open
      </button>
      {/* With a document there is something to share. The dialog is a chunk
          that comes with the first press. */}
      {doc.value && (
        <button
          class="bar-button bar-button--share"
          type="button"
          // The word gives way in a short bar, and the name must not.
          aria-label="Share"
          title="Share this document, or download it"
          aria-haspopup="dialog"
          onClick={(e) => {
            // Safari gives a button no focus for a click. With it here, the
            // dialog hands the focus back to this button when it closes.
            e.currentTarget.focus();
            loadShare();
            sharing.value = true;
          }}
        >
          <Icon name="share" size={16} />
          <span>Share</span>
        </button>
      )}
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
