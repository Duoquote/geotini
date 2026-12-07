// A property's value as the text of a table cell, and the text typed into a
// cell as a value. No type has to be picked: what is typed says what it is.
//
//   12, -0.5, 1e3     a number
//   true, false       a boolean
//   null              null
//   {"a": 1}, [1, 2]  JSON, for an object or a list
//   "12", "true"      text that would otherwise be one of the above
//   anything else     text, as typed
//   nothing           the feature has no such property
//
// Nothing here knows the page: the unit tests run it in Node.

export type Typed =
  | { value: unknown }
  /** An empty cell: the property is taken off the feature. */
  | { remove: true }
  | { error: string };

const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** What the text typed into a cell means. */
export function typed(text: string): Typed {
  const t = text.trim();
  if (t === '') return { remove: true };
  if (t === 'true') return { value: true };
  if (t === 'false') return { value: false };
  if (t === 'null') return { value: null };
  if (NUMBER.test(t)) {
    const value = Number(t);
    // 1e999 is a number to the pattern and not to JSON.
    return Number.isFinite(value) ? { value } : { value: text };
  }
  const first = t.charCodeAt(0);
  if (first === 0x7b || first === 0x5b || first === 0x22) {
    try {
      return { value: JSON.parse(t) as unknown };
    } catch (e) {
      const what = first === 0x22 ? 'quoted text' : first === 0x7b ? 'an object' : 'a list';
      return {
        error:
          `This starts like ${what} and isn't valid JSON. ${e instanceof Error ? e.message : ''}`.trim(),
      };
    }
  }
  return { value: text };
}

/** A value as a cell shows it. Undefined, a feature without the property, is an empty cell. */
export function shown(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/**
 * A value as the text to edit: what `typed` reads back as the same value.
 * Text that would be read as something else gets its quotes.
 */
export function editable(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') return JSON.stringify(value);
  const back = typed(value);
  return 'value' in back && back.value === value ? value : JSON.stringify(value);
}

/** Which kind of value a cell holds, for how it is drawn. */
export function kind(value: unknown): 'none' | 'text' | 'number' | 'other' {
  if (value === undefined) return 'none';
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number') return 'number';
  return 'other';
}
