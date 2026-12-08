// What the geotini tab has for a document of several features: the choice
// between one string for the whole document and a string per feature, and
// what is said under the one string. A chunk of its own (ui/lazy.ts), since
// one geometry needs none of it.

import type { JSX } from 'preact';
import { WHOLE_ABOVE, doc, draft, mode, one, setMode, tooBig, wholing } from '../state/store.ts';
import { count, n } from './format.ts';
import { Icon } from './Icon.tsx';

const MODES = [
  { id: 'whole', label: 'Whole', title: 'One string for the whole document' },
  { id: 'each', label: 'Per feature', title: 'A string for each feature' },
] as const;

/** One string for the whole document, or one per feature: one of the two is pressed. */
export function Switch(): JSX.Element {
  return (
    <div class="switch" role="group" aria-label="Write the document as">
      {MODES.map((m) => (
        <button
          key={m.id}
          class="switch__button"
          type="button"
          title={m.title}
          aria-pressed={mode.value === m.id}
          onClick={() => setMode(m.id)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

/** For strings that were pasted and are shown as one: that one isn't at their settings. */
export function Given(): JSX.Element {
  return (
    <p class="message" data-given>
      <Icon name="info" />
      <span class="message__text">
        The strings you gave are at their own settings. This one is written at the options below.
      </span>
    </p>
  );
}

/**
 * In the Share dialog, under a link that is the document's one string.
 * Nothing in a link shows that the features are one geometry in it.
 */
export function Linked(props: { type: string; members: number }): JSX.Element {
  return (
    <p class="message" role="status" data-share="one-geometry">
      <Icon name="info" />
      <span class="message__text">
        This link has the document as one {props.type} string. Opened again it's one geometry, not{' '}
        {count(props.members, 'separate feature')}. Per feature in the geotini tab makes a link that
        keeps them apart.
      </span>
    </p>
  );
}

/** Under the strings: what the one string is and what editing it does, or why there is none. */
export function Notes(): JSX.Element | null {
  const d = doc.value;
  if (!d || d.features < 2) return null;
  if (mode.value === 'each') {
    // The one line that says why a big document isn't one string to start with.
    return tooBig.value ? (
      <p class="note" data-whole="held">
        A string per feature, because one string for {n(d.positions)} positions takes a while to
        write. Over {n(WHOLE_ABOVE)} it is written when Whole is pressed.
      </p>
    ) : null;
  }
  // What was typed over the string has its own message, or none yet.
  if (draft.value !== null) return null;
  const w = one.value;
  if (!w) {
    return (
      <p class="note" role="status" data-whole="writing">
        Writing one string for {count(d.features, 'feature')}:{' '}
        {Math.round((wholing.value ?? 0) * 100)}%.
      </p>
    );
  }
  if (!w.ok) {
    return (
      <div class="message message--stack" role="status" data-whole="none">
        <Icon name="info" />
        <div class="message__text">
          <p>{w.message}</p>
          <p class="message__actions">
            <button
              class="text-button text-button--go"
              type="button"
              onClick={() => setMode('each')}
            >
              Show a string per feature
            </button>
          </p>
        </div>
      </div>
    );
  }
  const without = d.features - w.members;
  const cut = w.text.length < w.chars;
  return (
    <p class="note" id="whole-note" data-whole="note">
      One string for{' '}
      {without > 0
        ? `${n(w.members)} of the ${n(d.features)} features: ${count(without, 'has', 'have')} no geometry.`
        : d.features === 2
          ? 'both features.'
          : `all ${n(d.features)} features.`}{' '}
      {cut
        ? `It has ${n(w.chars)} characters, too many for a text box, so this is its start. Copy takes all of it.`
        : `Editing it replaces ${without > 0 ? 'all of them' : 'them'} with this one ${w.members === 1 ? 'geometry' : w.type}, and undo brings them back.`}
    </p>
  );
}
