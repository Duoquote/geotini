// The panel: a summary of the document, the tabs, and the open tab's text.
// The same markup is the side column on wide screens and the bottom sheet
// on phones; sheet.ts and app.css make the difference.

import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { TYPE_NAMES, type Problem } from '../data/types.ts';
import { examples } from '../state/examples.ts';
import {
  answer,
  asking,
  cancelLoad,
  doc,
  edit,
  load,
  loadError,
  loading,
  loads,
  notice,
  openFiles,
  opened,
  partial,
  paste,
  problem,
  replaceWith,
  reset,
  setView,
  sizing,
  tab,
  texts,
  view,
  viewable,
  type Format,
  type Summary as Doc,
  type Tab,
} from '../state/store.ts';
import { Copy } from './Copy.tsx';
import { bytes, count, n, share, short } from './format.ts';
import { Icon } from './Icon.tsx';
import { editor, loadEditor, loadTable, loadTools, loadUrl, table, tools } from './lazy.ts';
import { attachSheet, snap } from './sheet.ts';

const TABS: { id: Tab; label: string }[] = [
  { id: 'geotini', label: 'geotini' },
  { id: 'geojson', label: 'GeoJSON' },
  { id: 'table', label: 'Table' },
];

const FIELD: Record<Format, { label: string; many: string; placeholder: string }> = {
  geotini: {
    label: 'geotini string',
    many: 'One string per line',
    placeholder: 'Paste a geotini string here. GeoJSON works too.',
  },
  geojson: {
    label: 'GeoJSON',
    many: 'GeoJSON',
    placeholder: 'Paste GeoJSON here: a geometry, a Feature or a FeatureCollection.',
  },
};

/** A short name for what a document holds, like "Polygon" or "3 features". */
function describe(d: Doc): string {
  if (d.features === 1) return TYPE_NAMES.find((t) => d.types[t]) ?? 'A feature with no geometry';
  return d.root === 'geometries'
    ? count(d.features, 'geometry', 'geometries')
    : count(d.features, 'feature');
}

function Summary(): JSX.Element {
  const a = asking.value;
  const l = loading.value;
  const d = doc.value;
  if (a) {
    return (
      <div class="summary">
        <p class="summary__title">
          {a.name} is {bytes(a.blob.size)}
        </p>
        <p class="summary__actions" data-no-drag>
          <button class="text-button text-button--go" type="button" onClick={() => answer(true)}>
            Open it
          </button>
          <button class="text-button" type="button" onClick={() => answer(false)}>
            Cancel
          </button>
        </p>
        <p class="summary__sub summary__sub--wide">That may be more than a phone can hold.</p>
      </div>
    );
  }
  if (l) {
    const share = l.total > 0 ? Math.min(1, l.done / l.total) : 0;
    return (
      <div class="summary" data-loading>
        <p class="summary__title" role="status">
          {l.cancelling ? 'Stopping' : `Reading ${l.name || 'the pasted text'}`}
        </p>
        <p class="summary__actions" data-no-drag>
          <button class="text-button" type="button" disabled={l.cancelling} onClick={cancelLoad}>
            Cancel
          </button>
        </p>
        <p class="summary__sub summary__sub--wide">
          {bytes(l.done)} of {bytes(l.total)}
          {l.features > 0 && `, ${count(l.features, 'feature')} so far`}
        </p>
        <div
          class="summary__progress"
          role="progressbar"
          aria-label="Reading the file"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
        >
          <div class="summary__progress-bar" style={{ transform: `scaleX(${share})` }} />
        </div>
      </div>
    );
  }
  if (!d) {
    return (
      <div class="summary">
        <p class="summary__title">Nothing here yet</p>
        <p class="summary__sub summary__sub--wide">
          Paste GeoJSON or a geotini string, or open a file.
        </p>
      </div>
    );
  }
  const s = d.sizes;
  // In reading order: the first row, then the second.
  return (
    <div class="summary">
      <p class="summary__title">{describe(d)}</p>
      {s ? (
        <p class="summary__big">
          {short(s.chars)} <span class="summary__unit">characters</span>
        </p>
      ) : (
        <p class="summary__big summary__big--wait">Counting</p>
      )}
      <p class="summary__sub">{count(d.positions, 'position')}</p>
      <p class="summary__sub summary__sub--stat">
        {s
          ? s.jsonChars > 0 && `${share(s.chars, s.jsonChars)} of ${short(s.jsonChars)} as GeoJSON`
          : `${Math.round((sizing.value ?? 0) * 100)}% of the strings`}
      </p>
    </div>
  );
}

function Tabs(): JSX.Element {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const at = TABS.findIndex((t) => t.id === tab.value) + (e.key === 'ArrowLeft' ? 2 : 1);
    const next = TABS[at % 3]?.id ?? 'geotini';
    tab.value = next;
    document.getElementById(`tab-${next}`)?.focus();
    e.preventDefault();
  };
  return (
    <div class="tabs" role="tablist" aria-label="Forms of the geometry" onKeyDown={onKey}>
      {TABS.map((t) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          class="tab"
          type="button"
          role="tab"
          aria-selected={tab.value === t.id}
          aria-controls="tabpanel"
          tabIndex={tab.value === t.id ? 0 : -1}
          onClick={() => (tab.value = t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

const degrees = (v: number): string => v.toFixed(5);

/** What a file held, once it is open. */
function Facts({ d }: { d: Doc }): JSX.Element {
  const types = TYPE_NAMES.filter((t) => d.types[t]).map((t) => `${n(d.types[t] ?? 0)} ${t}`);
  return (
    <>
      <dl class="facts">
        <dt>{d.name === null ? 'Source' : 'File'}</dt>
        <dd>
          {d.name ?? 'Pasted text'}
          <span class="facts__more">
            {d.format}, {bytes(d.bytes)}
          </span>
        </dd>
        <dt>Features</dt>
        <dd>
          {n(d.features)}
          {d.empty > 0 && <span class="facts__more">{n(d.empty)} without a geometry</span>}
        </dd>
        {types.length > 0 && (
          <>
            <dt>Geometry</dt>
            <dd>{types.join(', ')}</dd>
          </>
        )}
        <dt>Positions</dt>
        <dd>
          {n(d.positions)}
          {d.hasZ && (
            <span class="facts__more">{d.hasM ? 'some with Z and M' : 'some with Z'}</span>
          )}
        </dd>
        {d.bounds && (
          <>
            <dt>Bounds</dt>
            <dd class="facts__bounds">
              {degrees(d.bounds[0])}, {degrees(d.bounds[1])}
              <br />
              {degrees(d.bounds[2])}, {degrees(d.bounds[3])}
            </dd>
          </>
        )}
      </dl>
      {d.notes.map((note) => (
        <p class="message" key={note}>
          <Icon name="info" />
          <span class="message__text">{note}</span>
        </p>
      ))}
    </>
  );
}

/**
 * What a refusal says: which string, the code of SPEC.md section 14, the
 * place in the string when the worker found one, and a sentence in plain
 * words. `onSelect` selects the place in the text it came from.
 */
function Refusal({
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
            aria-label={`Select the marked place in the text: ${e.label}`}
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

function Field({ format }: { format: Format }): JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null);
  const text = texts[format].value;
  const d = doc.value;
  const shown = partial[format].value;
  const p = problem.value?.format === format ? problem.value : null;
  const note = notice.value?.format === format ? notice.value : null;
  const field = FIELD[format];
  const empty = d === null && text === '';

  // Typing the first character of the other format moves the text to its
  // tab. The caret goes with it, before the next key can arrive: a layout
  // effect, because a later one lost keys typed fast.
  useLayoutEffect(() => {
    const el = input.current;
    if (el?.value.length === 1 && document.activeElement === document.body) {
      el.focus();
      el.setSelectionRange(1, 1);
    }
  }, [format]);

  // The strings as a list of rows: the only way a long document has, and a
  // choice for any with more than one string.
  const listed = format === 'geotini' && d !== null && view.value === 'list';
  const Tools = tools.value;
  // The GeoJSON tab's editor comes with the tab. Until it is here, and if
  // it never comes, the text is in a plain box.
  const Editor = format === 'geojson' ? editor.value : null;
  // A plain box lays out all of its text: 1,000,000 characters in one held
  // the main thread for over a second at 4 times slowdown while the editor
  // was on its way, and 143,000 for 230 ms. Longer text waits for the editor, and
  // the box has its start.
  const waiting = format === 'geojson' && !Editor && text.length > 20_000;
  useEffect(() => {
    if (format === 'geojson') loadEditor();
  }, [format]);

  // Shows the place of a refusal in the text, if the text is still the one
  // that was refused.
  const selectIn = (start: number, end: number): void => {
    const el = input.current;
    if (!el || end > el.value.length) return;
    el.focus();
    el.setSelectionRange(start, end);
  };

  const onPaste = (e: ClipboardEvent): void => {
    const el = input.current;
    if (!el || !e.clipboardData) return;
    const files = [...e.clipboardData.files];
    if (files.length > 0) {
      e.preventDefault();
      openFiles(files);
      return;
    }
    const pasted = e.clipboardData.getData('text/plain');
    if (el.readOnly) {
      // The box shows the start of a big document. A paste replaces it.
      e.preventDefault();
      replaceWith(pasted);
    } else if (el.selectionStart === 0 && el.selectionEnd === el.value.length && paste(pasted)) {
      // It was too long for the box, or not one of the box's two formats,
      // and has gone the way a file goes.
      e.preventDefault();
    }
  };

  let label = (d?.features ?? 0) > 1 ? field.many : field.label;
  if (listed) label = count(d.features, 'string');
  else if (shown !== null && d) label = `The first ${n(shown)} of ${count(d.features, 'feature')}`;

  return (
    <>
      <div class={empty || format === 'geotini' ? 'field field--fit' : 'field'}>
        <div class="field__head">
          {listed ? (
            <p class="field__label" id="list-label">
              {label}
            </p>
          ) : (
            <label class="field__label" id={`label-${format}`} for={`input-${format}`}>
              {label}
            </label>
          )}
          <div class="field__actions">
            {format === 'geotini' && viewable.value && (
              <div class="switch" role="group" aria-label="Show the strings as">
                {(['text', 'list'] as const).map((v) => (
                  <button
                    key={v}
                    class="switch__button"
                    type="button"
                    aria-pressed={view.value === v}
                    onClick={() => setView(v)}
                  >
                    {v === 'text' ? 'Text' : 'List'}
                  </button>
                ))}
              </div>
            )}
            {listed && shown !== null && (
              <button class="text-button" type="button" onClick={reset}>
                <Icon name="close" size={14} />
                Clear
              </button>
            )}
            {!listed && shown === null && (
              <Copy
                text={text}
                label=""
                disabled={text === ''}
                fallback={() => input.current?.select()}
              />
            )}
          </div>
        </div>
        {listed && Tools && <Tools.StringList />}
        {Editor ? (
          <Editor.JsonEditor
            value={text}
            readOnly={shown !== null}
            problem={p ? p.message : null}
            labelledBy="label-geojson"
            describedBy={p ? 'problem' : shown !== null ? 'partial' : undefined}
            placeholder={field.placeholder}
            // The box it takes the place of may have the caret in it.
            caret={document.activeElement === input.current ? input.current?.selectionStart : null}
          />
        ) : (
          <textarea
            hidden={listed}
            ref={input}
            id={`input-${format}`}
            class={format === 'geojson' ? 'field__input field__input--json' : 'field__input'}
            value={waiting ? text.slice(0, 20_000) : text}
            placeholder={field.placeholder}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            readOnly={shown !== null || waiting}
            aria-busy={waiting}
            aria-invalid={p !== null}
            aria-describedby={p ? 'problem' : shown !== null ? 'partial' : undefined}
            onInput={(e) => edit(format, e.currentTarget.value)}
            onPaste={onPaste}
          />
        )}
      </div>
      {shown !== null && !listed && (
        <p class="message" id="partial">
          <Icon name="info" />
          <span class="message__text">
            The whole text is too long for a text box, so this is only its start. The map and the
            numbers are for all of it.
          </span>
        </p>
      )}
      {p && (
        <p class="message message--error" id="problem" role="alert">
          <Icon name="alert" />
          <span class="message__text">
            <Refusal p={p} onSelect={selectIn} />
          </span>
        </p>
      )}
      {note && !p && (
        <p class="message" role="status">
          <Icon name="info" />
          <span class="message__text">{note.message}</span>
        </p>
      )}
      {format === 'geotini' && d && Tools && <Tools.Below />}
      {(empty || format === 'geotini') && (
        <>
          <div class="examples">
            <p class="examples__label" id="examples-label">
              {empty ? 'Or start from an example' : 'Examples'}
            </p>
            <ul class="examples__list" aria-labelledby="examples-label">
              {examples.map((x) => (
                <li key={x.label}>
                  <button class="chip" type="button" onClick={() => load(x.geojson)}>
                    {x.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {empty && (
            <p class="fineprint">
              Everything runs in your browser. Nothing is uploaded.
              <span class="fineprint__drop"> To open a file, drop it anywhere on the page.</span>
            </p>
          )}
        </>
      )}
    </>
  );
}

/** Why a file didn't open. The document that was there is still there. */
function LoadError(): JSX.Element | null {
  const e = loadError.value;
  if (!e) return null;
  const p = e.problem;
  return (
    <p class="message message--error" role="alert" data-load-error>
      <Icon name="alert" />
      <span class="message__text">
        <strong class="message__title">
          {e.name ? `${e.name} didn't open.` : "The pasted text didn't open."}
        </strong>{' '}
        <Refusal p={p} />
      </span>
      <button
        class="message__close"
        type="button"
        aria-label="Dismiss"
        onClick={() => (loadError.value = null)}
      >
        <Icon name="close" size={14} />
      </button>
    </p>
  );
}

export function Panel(): JSX.Element {
  const panel = useRef<HTMLElement>(null);
  const grab = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);

  // Another tab or a newly loaded document starts at its top. An example is
  // picked from far down the body, and the result is at the top of it.
  const open = tab.value;
  const loaded = loads.value;
  const Tools = tools.value;
  const Table = table.value;
  const failed = loadError.value;
  useEffect(() => {
    if (open === 'table') loadTable();
  }, [open]);
  // Writing scrollTop makes the browser lay the panel out on the spot, which
  // is 12 ms with a new document in it, and 50 on a phone. So it is only
  // written when the body has been scrolled.
  const scrolled = useRef(false);
  useLayoutEffect(() => {
    if (body.current && scrolled.current) body.current.scrollTop = 0;
    scrolled.current = false;
  }, [open, loaded, failed]);

  // A file that didn't open says why in the body. On a phone the sheet may
  // be down at its peek, where the body can't be seen.
  useEffect(() => {
    if (failed && snap.peek() === 'peek') snap.value = 'half';
  }, [failed]);

  useEffect(() => {
    const p = panel.current;
    const g = grab.current;
    const app = p?.parentElement;
    if (!p || !g || !app) return;
    return attachSheet(app, p, g);
  }, []);

  const d = doc.value;
  // The tools come with the first document, if the idle page hasn't
  // fetched them by then.
  // So does what keeps the address bar a link to the document.
  useEffect(() => {
    if (!d) return;
    loadTools();
    loadUrl();
  }, [d !== null]);

  return (
    <section class="panel" ref={panel} aria-label="Geometry">
      <div class="panel__grab" ref={grab}>
        <button
          class="panel__handle"
          type="button"
          aria-label="Resize the panel"
          aria-expanded={snap.value !== 'peek'}
        />
        <Summary />
      </div>
      <Tabs />
      <div
        class="panel__body"
        ref={body}
        id="tabpanel"
        role="tabpanel"
        aria-labelledby={`tab-${tab.value}`}
        tabIndex={-1}
        onScroll={() => (scrolled.current = true)}
      >
        <LoadError />
        {d &&
          opened.value &&
          // A frame after the summary, when the tools are there to count it.
          (Tools ? (
            <Tools.Later key={loaded} after={1}>
              <Facts d={d} />
            </Tools.Later>
          ) : (
            <Facts d={d} />
          ))}
        {open === 'table' ? Table && <Table.Table /> : <Field key={open} format={open} />}
      </div>
    </section>
  );
}
