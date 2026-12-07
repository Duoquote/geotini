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

export function Copy(props: Props): JSX.Element {
  const copied = useSignal(false);
  const copy = async (): Promise<void> => {
    try {
      const text = typeof props.text === 'string' ? props.text : await props.text();
      if (text === null) return;
      await navigator.clipboard.writeText(text);
      copied.value = true;
      setTimeout(() => (copied.value = false), 1500);
    } catch {
      // No clipboard access.
      props.fallback?.();
    }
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
