// A button that copies text. The text can be asked for when the button is
// pressed, for a string too long to keep in the page.

import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { Icon } from './Icon.tsx';

interface Props {
  /** The text, or a way to get it. Null means there is nothing to copy. */
  text: string | (() => Promise<string | null>);
  /** What a screen reader says the button copies. */
  label: string;
  /** Only the icon: for a row of a list. */
  bare?: boolean;
  class?: string;
  disabled?: boolean;
  /** Called when the clipboard can't be written, to select the text for the keyboard. */
  fallback?: () => void;
  tabIndex?: number;
}

/**
 * Writes text that is still on its way. Safari takes the clipboard only
 * inside the press itself: a write that comes after an await, when the
 * worker has answered, is refused there. So the clipboard is given the
 * promise during the press, as a ClipboardItem, and waits for it itself.
 * A browser that doesn't take that waits for the text and writes it then.
 */
function write(text: Promise<string>): Promise<void> {
  const late = (): Promise<void> => text.then((t) => navigator.clipboard.writeText(t));
  try {
    const blob = text.then((t) => new Blob([t], { type: 'text/plain' }));
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]).catch(late);
  } catch {
    // No ClipboardItem, or one that takes no promise.
    return late();
  }
}

export function Copy(props: Props): JSX.Element {
  const copied = useSignal(false);
  // Not an async function: nothing may be awaited before the clipboard is
  // asked, or the press is over by then.
  const copy = (): void => {
    const source = props.text;
    let nothing = false;
    let done: Promise<void>;
    try {
      done =
        typeof source === 'string'
          ? navigator.clipboard.writeText(source)
          : write(
              source().then((t) => {
                if (t !== null) return t;
                nothing = true;
                throw new Error('nothing to copy');
              }),
            );
    } catch (e) {
      // No clipboard at all: a page that isn't served securely.
      done = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    done.then(
      () => {
        copied.value = true;
        setTimeout(() => (copied.value = false), 1500);
      },
      () => {
        // No clipboard access.
        if (!nothing) props.fallback?.();
      },
    );
  };
  return (
    <button
      class={props.class ?? 'text-button'}
      type="button"
      disabled={props.disabled}
      aria-label={props.bare ? (copied.value ? 'Copied' : props.label) : undefined}
      title={props.bare ? props.label : undefined}
      tabIndex={props.tabIndex}
      data-copied={copied.value || undefined}
      onClick={copy}
    >
      <Icon name={copied.value ? 'check' : 'copy'} size={14} />
      {!props.bare && (copied.value ? 'Copied' : 'Copy')}
      {!props.bare && props.label !== '' && <span class="sr-only"> {props.label}</span>}
    </button>
  );
}
