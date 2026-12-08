// The GeoJSON tab's editor: CodeMirror 6, in a chunk of its own that loads
// when the tab is first opened. Only what the tab needs of it: the JSON
// language for colors, line numbers, undo, and a mark where the text
// stopped being JSON. The mark is a decoration made here: CodeMirror's own
// lint package would add 6 kB for a tooltip and a panel the tab has no use
// for, since the message is under the editor already.
//
// Typing is the editor's alone. The text goes to the data worker a moment
// after the last key, and comes back as the document, the map and the
// strings, or as a problem with its place marked. The other way round, a
// change made on the map or in the table arrives here as new text, and
// only the part of it that differs is put into the editor.

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import {
  Annotation,
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  placeholder,
  type DecorationSet,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { JSON_LIMIT } from '../data/types.ts';
import { edit, openFiles, paste, replaceWith } from '../state/store.ts';
import '../styles/editor.css';

// Marks a change the editor was given, as opposed to one that was typed.
const given = Annotation.define<boolean>();

// The colors are the theme's tokens, so the editor follows light and dark
// without being told.
const colors = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--text)', fontWeight: '500' },
  { tag: tags.string, color: 'var(--accent)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--text)' },
  { tag: tags.punctuation, color: 'var(--text-muted)' },
]);

// The place of a problem: its character, and its line so that the eye
// finds it. It moves with the text as the text is edited.
const mark = StateEffect.define<{ at: number; why: string } | null>();
const marked = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = marks.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(mark)) continue;
      const m = e.value;
      const length = tr.state.doc.length;
      if (!m || length === 0) {
        next = Decoration.none;
        continue;
      }
      // The character the parser stopped at, or the last one before it
      // that can be seen: the end of the text and a line break can't.
      let at = Math.min(m.at, length - 1);
      while (at > 0 && /\s/.test(tr.state.doc.sliceString(at, at + 1))) at--;
      const line = tr.state.doc.lineAt(at);
      const ranges: Range<Decoration>[] = [
        Decoration.line({ class: 'cm-bad-line' }).range(line.from),
        Decoration.mark({ class: 'cm-bad', attributes: { title: m.why } }).range(at, at + 1),
      ];
      next = Decoration.set(ranges);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** How long after the last key the text is read, by its length. */
const wait = (length: number): number => (length < 50_000 ? 250 : length < 400_000 ? 500 : 900);

/**
 * Where a JSON.parse message says the text went wrong, as an offset into
 * it. Chromium says "at position 12", Firefox "at line 3 column 4", and
 * Safari says neither.
 */
function placeOf(message: string, state: EditorState): number | null {
  const at = /position (\d+)/.exec(message);
  if (at) return Math.min(Number(at[1]), state.doc.length);
  const where = /line (\d+) column (\d+)/.exec(message);
  if (!where) return null;
  const line = Number(where[1]);
  if (line < 1 || line > state.doc.lines) return null;
  return Math.min(state.doc.line(line).from + Number(where[2]) - 1, state.doc.length);
}

/** The first place the editor's own parser gave up, for a browser that names none. */
function firstError(state: EditorState): number | null {
  let found: number | null = null;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (found !== null) return false;
      if (node.type.isError) found = node.from;
      return undefined;
    },
  });
  return found;
}

interface Props {
  value: string;
  /** The text is only the start of a big document: it is shown, not edited. */
  readOnly: boolean;
  /** Why the text didn't parse, in the worker's words, or null. */
  problem: string | null;
  /** The ids of what labels and describes the editor. */
  labelledBy: string;
  describedBy?: string | undefined;
  placeholder: string;
  /**
   * Where the caret was in the plain box this editor takes the place of,
   * when it was in it. Only read when the editor is made.
   */
  caret?: number | null | undefined;
}

/** What the tests ask the editor through its element. */
export interface EditorHooks {
  /** All of the text, also the lines that aren't drawn. */
  text(): string;
}

export function JsonEditor(props: Props): JSX.Element {
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const writable = useRef(new Compartment());
  const described = useRef(new Compartment());
  // The text the store was last given from here, or that it gave. A value
  // that is neither was made elsewhere and has to go into the editor.
  const known = useRef(props.value);
  const timer = useRef(0);

  // In the commit that puts it in the page, not after it: a key that is
  // on its way while the plain box gives way to the editor lands in one
  // of the two, with the caret where it was.
  useLayoutEffect(() => {
    const parent = holder.current;
    if (!parent) return;
    const flush = (): void => {
      window.clearTimeout(timer.current);
      timer.current = 0;
      const v = view.current;
      if (!v) return;
      const text = v.state.doc.toString();
      if (text === known.current) return;
      known.current = text;
      edit('geojson', text);
    };
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          json(),
          syntaxHighlighting(colors),
          placeholder(props.placeholder),
          marked,
          writable.current.of(EditorState.readOnly.of(props.readOnly)),
          described.current.of([]),
          EditorView.contentAttributes.of({
            'aria-labelledby': props.labelledBy,
            // The text is what scrolls, and it takes the keys that scroll
            // it. Said outright, for tools that don't count an editable
            // element as one the keyboard reaches.
            tabindex: '0',
            spellcheck: 'false',
            autocapitalize: 'off',
            autocorrect: 'off',
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.every((t) => t.annotation(given))) return;
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(flush, wait(update.state.doc.length));
          }),
          EditorView.domEventHandlers({
            // What was typed is read before anything else can change the
            // document: a tool on the map, a cell of the table.
            blur: () => {
              if (timer.current !== 0) flush();
            },
            paste(e, editor) {
              const clip = e.clipboardData;
              if (!clip) return false;
              const files = [...clip.files];
              if (files.length > 0) {
                e.preventDefault();
                openFiles(files);
                return true;
              }
              const text = clip.getData('text/plain');
              const all = editor.state.selection.main;
              if (editor.state.readOnly) {
                // The start of a big document. A paste replaces it.
                e.preventDefault();
                replaceWith(text);
                return true;
              }
              if (all.from === 0 && all.to === editor.state.doc.length && paste(text, JSON_LIMIT)) {
                // Too long for the editor, or not GeoJSON: it went the way
                // a file goes.
                e.preventDefault();
                return true;
              }
              return false;
            },
          }),
        ],
      }),
    });
    view.current = v;
    // Typing goes on where it was: in the box the editor replaced, or after
    // the first character of GeoJSON typed into the other tab's box.
    let caret = props.caret ?? null;
    if (caret === null && props.value.length === 1 && document.activeElement === document.body) {
      caret = 1;
    }
    if (caret !== null) {
      v.focus();
      v.dispatch({ selection: { anchor: Math.min(caret, v.state.doc.length) } });
    }
    (parent as HTMLElement & Partial<EditorHooks>).text = () => v.state.doc.toString();
    return () => {
      if (timer.current !== 0) flush();
      view.current = null;
      v.destroy();
    };
    // The editor is made once. What changes after is given to it below.
  }, []);

  // Text that was made elsewhere: only what differs is replaced, so the
  // caret and the scroll stay where they were when they can.
  const { value } = props;
  useEffect(() => {
    const v = view.current;
    if (!v || value === known.current) return;
    known.current = value;
    window.clearTimeout(timer.current);
    timer.current = 0;
    const old = v.state.doc.toString();
    if (old === value) return;
    const most = Math.min(old.length, value.length);
    let head = 0;
    while (head < most && old.charCodeAt(head) === value.charCodeAt(head)) head++;
    let tail = 0;
    while (
      tail < most - head &&
      old.charCodeAt(old.length - 1 - tail) === value.charCodeAt(value.length - 1 - tail)
    ) {
      tail++;
    }
    v.dispatch({
      changes: {
        from: head,
        to: old.length - tail,
        insert: value.slice(head, value.length - tail),
      },
      // Not a step of the editor's own undo, which is for what was typed.
      annotations: [given.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value]);

  const { readOnly, describedBy } = props;
  useEffect(() => {
    view.current?.dispatch({
      effects: [
        writable.current.reconfigure(EditorState.readOnly.of(readOnly)),
        described.current.reconfigure(
          EditorView.contentAttributes.of({
            'aria-readonly': String(readOnly),
            ...(describedBy ? { 'aria-describedby': describedBy } : {}),
          }),
        ),
      ],
    });
  }, [readOnly, describedBy]);

  // The place where the text stopped being JSON, marked in the text.
  const { problem } = props;
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const at = problem === null ? null : (placeOf(problem, v.state) ?? firstError(v.state));
    v.dispatch({ effects: mark.of(at === null || problem === null ? null : { at, why: problem }) });
  }, [problem, value]);

  return <div class="editor" ref={holder} data-invalid={problem !== null || undefined} />;
}
