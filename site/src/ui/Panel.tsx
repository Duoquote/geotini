// The panel: a summary of the document, the tabs, and the open tab's text.
// The same markup is the side column on wide screens and the bottom sheet
// on phones; sheet.ts and app.css make the difference.

import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { TYPE_NAMES } from '../data/types.ts';
import { examples } from '../state/examples.ts';
import {
  asking,
  doc,
  draft,
  edit,
  load,
  loadError,
  loading,
  loads,
  mode,
  notice,
  one,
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
  wholeString,
  wholing,
  type Format,
  type Summary as Doc,
  type Tab,
} from '../state/store.ts';
import { Copy } from './Copy.tsx';
import { count, n, share, short } from './format.ts';
import { Icon } from './Icon.tsx';
import {
  editor,
  files,
  loadEditor,
  wantFiles,
  loadTable,
  loadTools,
  loadUrl,
  loadWhole,
  table,
  tools,
  whole as wholeUi,
} from './lazy.ts';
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
  const d = doc.value;
  // A file that is being read, or waits for a yes: ui/Files.tsx says so.
  const Files = files.value;
  if (asking.value || loading.value) {
    return Files ? <Files.Reading /> : <div class="summary" />;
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
  // The document as one string, when it is shown that way: what the string
  // is and its own sizes. Otherwise the sizes of the features' strings.
  const whole = mode.value === 'whole';
  const w = one.value;
  const s = whole ? (w?.ok ? w : null) : d.sizes;
  const percent = (v: number | null): number => Math.round((v ?? 0) * 100);
  const from = w?.ok ? `from ${count(w.members, 'feature')}` : '';
  const sub = `${from && `${from}, `}${count(d.positions, 'position')}`;
  // In reading order: the first row, then the second.
  return (
    <div class="summary">
      <p class="summary__title">{w?.ok ? w.type : describe(d)}</p>
      {s ? (
        <p class="summary__big">
          {short(s.chars)} <span class="summary__unit">characters</span>
        </p>
      ) : (
        <p class="summary__big summary__big--wait">
          {whole ? (w ? 'No single string' : 'Writing') : 'Counting'}
        </p>
      )}
      {/* Both counts where the line has room for them: about 32 characters
          next to "3.0 million characters". Past that it is the features,
          and the positions are in the file's card and in Per feature. */}
      <p class="summary__sub">{sub.length > 32 && w?.ok ? from : sub}</p>
      <p class="summary__sub summary__sub--stat">
        {s
          ? s.jsonChars === null
            ? `Counting: ${percent(wholing.value)}%`
            : s.jsonChars > 0 &&
              // Short beside the longer line of one string. Sizes has the number.
              `${share(s.chars, s.jsonChars)} of ${whole ? '' : `${short(s.jsonChars)} as `}GeoJSON`
          : whole
            ? !w && `${percent(wholing.value)}% of one string`
            : `${percent(sizing.value)}% of the strings`}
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

function Field({ format }: { format: Format }): JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null);
  const d = doc.value;
  // A document of several features is one string here, unless a string per
  // feature was asked for. `w` is that string, once it is written.
  const whole = format === 'geotini' && mode.value === 'whole';
  const w = whole ? one.value : null;
  const long = w?.ok === true && w.text.length < w.chars;
  // What was typed over that string and isn't the document, at least yet.
  const over = format === 'geotini' ? draft.value : null;
  const text = over ?? (whole ? (w?.ok ? w.text : '') : texts[format].value);
  const shown = whole || over !== null ? null : partial[format].value;
  // Nothing to type in: the start of a long text, or a string on its way.
  const fixed = over === null && (whole ? !w?.ok || long : shown !== null);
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
  const listed =
    format === 'geotini' && d !== null && !whole && over === null && view.value === 'list';
  const Tools = tools.value;
  // The choice between one string and one per feature comes with the first
  // document that has several, and takes the label's place.
  const many = format === 'geotini' && (d?.features ?? 0) > 1;
  const Whole = many ? wholeUi.value : null;
  useEffect(() => {
    if (many) loadWhole();
  }, [many]);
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

  let label = (d?.features ?? 0) > 1 && !whole ? field.many : field.label;
  if (listed) label = count(d.features, 'string');
  else if (shown !== null && d) label = `The first ${n(shown)} of ${count(d.features, 'feature')}`;

  return (
    <>
      <div class={empty || format === 'geotini' ? 'field field--fit' : 'field'}>
        <div class="field__head">
          {Whole ? (
            <Whole.Switch />
          ) : listed ? (
            <p class="field__label" id="list-label">
              {label}
            </p>
          ) : (
            <label class="field__label" id={`label-${format}`} for={`input-${format}`}>
              {label}
            </label>
          )}
          <div class="field__actions">
            {format === 'geotini' && !whole && over === null && viewable.value && (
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
                // All of a string that the box has only the start of.
                text={long && over === null ? wholeString : text}
                label=""
                disabled={text === ''}
                fallback={() => input.current?.select()}
              />
            )}
          </div>
        </div>
        {/* Why a big document isn't one string: right under the choice. */}
        {Whole && !whole && <Whole.Notes />}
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
            // A document with no single string has a message where it would be.
            hidden={listed || (whole && over === null && w?.ok === false)}
            ref={input}
            id={`input-${format}`}
            class={
              format === 'geojson'
                ? 'field__input field__input--json'
                : long && over === null
                  ? 'field__input field__input--start'
                  : 'field__input'
            }
            value={waiting ? text.slice(0, 20_000) : text}
            // The note under the box says that a string is being written.
            placeholder={whole ? '' : field.placeholder}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            readOnly={fixed || waiting}
            aria-label={Whole ? (whole ? 'The document as one string' : field.many) : undefined}
            aria-busy={waiting || (whole && over === null && !w)}
            aria-invalid={p !== null}
            aria-describedby={
              p ? 'problem' : whole ? 'whole-note' : shown !== null ? 'partial' : undefined
            }
            onInput={(e) => edit(format, e.currentTarget.value)}
            onPaste={onPaste}
          />
        )}
      </div>
      {Whole && whole && <Whole.Notes />}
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
            {Tools ? (
              <Tools.Refusal p={p} onSelect={selectIn} />
            ) : (
              // The place of it comes with the tools, a moment later.
              <>
                {p.code && <span class="message__code">{p.code} </span>}
                {p.message}
              </>
            )}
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
  // What says that a file didn't open, or what one held, is with the code
  // that opens files. A link that didn't open says it the same way, and
  // then nothing has asked for that chunk yet.
  const Files = files.value;
  const filed = failed !== null || (d !== null && opened.value);
  useEffect(() => {
    if (filed) wantFiles();
  }, [filed]);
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
        {Files && <Files.LoadError />}
        {d &&
          opened.value &&
          Files &&
          // A frame after the summary, when the tools are there to count it.
          (Tools ? (
            <Tools.Later key={loaded} after={1}>
              <Files.Facts d={d} />
            </Tools.Later>
          ) : (
            <Files.Facts d={d} />
          ))}
        {open === 'table' ? Table && <Table.Table /> : <Field key={open} format={open} />}
      </div>
    </section>
  );
}
