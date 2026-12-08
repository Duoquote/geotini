// What a refusal says, in the panel and where a file didn't open. It comes
// with the panel's tools (ui/Tools.tsx), a moment after the first screen:
// until then a refusal is its code and its sentence.

import type { JSX } from 'preact';
import type { Problem } from '../data/types.ts';
import { n } from './format.ts';
import '../styles/refusal.css';

/**
 * What a refusal says: which string, the code of SPEC.md section 14, the
 * place in the string when the worker found one, and a sentence in plain
 * words. `onSelect` selects the place in the text it came from.
 */
export function Refusal({
  p,
  onSelect,
}: {
  p: Problem;
  onSelect?: (start: number, end: number) => void;
}): JSX.Element {
  const e = p.excerpt;
  const where: string[] = [];
  if (p.line !== undefined) where.push(`Line ${n(p.line)}`);
  if (e) {
    const marked = e.select ? e.select[1] - e.select[0] : e.marked.length;
    where.push(
      marked === 0
        ? `after character ${n(e.length)}`
        : marked === 1
          ? `character ${n(e.position)} of ${n(e.length)}`
          : `characters ${n(e.position)} to ${n(e.position + marked - 1)} of ${n(e.length)}`,
    );
  }
  const select = e?.select;
  const text = e && (
    <>
      {e.cutBefore && '...'}
      {e.before}
      <mark
        class={e.marked === '' ? 'excerpt__mark excerpt__mark--end' : 'excerpt__mark'}
        title={e.label}
      >
        {e.marked}
      </mark>
      {e.after}
      {e.cutAfter && '...'}
    </>
  );
  return (
    <>
      {(p.code !== undefined || where.length > 0) && (
        <span class="message__head">
          {p.code && <span class="message__code">{p.code}</span>}
          {where.length > 0 && <span class="message__where">{where.join(', ')}</span>}
        </span>
      )}
      {e &&
        (onSelect && select ? (
          <button
            class="excerpt"
            type="button"
            // The name ends with the string that shows: a name that leaves
            // the visible text out is one that speech input can't say.
            aria-label={`Select the marked place in the text, ${e.label}: ${
              (e.cutBefore ? '...' : '') + e.before + e.marked + e.after + (e.cutAfter ? '...' : '')
            }`}
            onClick={() => onSelect(select[0], select[1])}
          >
            {text}
          </button>
        ) : (
          <span class="excerpt">{text}</span>
        ))}
      <span class="message__why">{p.message}</span>
    </>
  );
}
