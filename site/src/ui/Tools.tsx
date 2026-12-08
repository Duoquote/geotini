// The tools of the geotini tab: the list of strings, the options, the
// sizes, the note about canonical strings and the binary view. A chunk of
// its own (ui/lazy.ts), since the first screen is a text box and needs none
// of it.

import { signal, useSignal, useSignalEffect } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import * as data from '../data/client.ts';
import {
  CHECKS,
  DEFAULT_MAX_LENGTH,
  DEFAULT_MAX_POSITIONS,
  ENCODERS,
  MAX_PRECISION,
  settingsText,
  type Check,
  type Encoder,
  type Options,
} from '../data/options.ts';
import {
  FORM_TEXT,
  ROW_STRING,
  TYPE_NAMES,
  type Form,
  type Inspection,
  type Row,
  type TypeName,
  type Whole,
} from '../data/types.ts';
import {
  doc,
  mode,
  one,
  options,
  revealed,
  select,
  selected,
  setOptions,
  sizing,
  useCanonical,
  wholing,
  writeAgain,
  type Summary,
} from '../state/store.ts';
import '../styles/tools.css';

export { Refusal } from './Refusal.tsx';
import { Copy } from './Copy.tsx';
import { count, n, share } from './format.ts';
import { Icon } from './Icon.tsx';
import { whole as wholeUi } from './lazy.ts';

// The list of strings.

// Rows are asked for this many at a time, and this many beyond what shows
// are drawn, so a scroll has something to show before the next ones arrive.
const PAGE = 50;
const OVERSCAN = 4;
// How many rows of a new list get their strings in its first frame.
const FIRST_HALF = 6;
// A list is at most this tall, in rows.
const ROWS_SHOWN = 10;
// Browsers stop laying out somewhere past ten million pixels. A list taller
// than this is scrolled in proportion.
const MAX_HEIGHT = 8_000_000;

const TAG: Record<TypeName, string> = {
  Point: 'Pt',
  MultiPoint: 'MPt',
  LineString: 'Ln',
  MultiLineString: 'MLn',
  Polygon: 'Pg',
  MultiPolygon: 'MPg',
  GeometryCollection: 'GC',
};

interface Pages {
  stamp: number;
  rows: Map<number, Row[]>;
  asked: Set<number>;
}

/** Has the browser lay the element out now, in this task. */
function layOut(el: HTMLElement | null): void {
  el?.getBoundingClientRect();
}

/**
 * How many frames have been drawn since the component was first there, up
 * to `most`. The panel of a new document comes a part per frame: summary,
 * the facts of a file, list, options, sizes, binary form. Drawn in one frame it was a task of
 * 117 ms on the phone profile for a 10 MB file, and nothing may hold the
 * main thread for 50. Most of that was style and layout: text laid out for
 * the first time costs about ten times what it costs after.
 *
 * With `settle`, each part is laid out in the task that made it, not in
 * the frame that follows. A frame also has the map's drawing in it, 15 to
 * 19 ms of it on that profile while tiles arrive, and the two together
 * were over 50.
 */
function useFrames(most: number, settle = false): number {
  const drawn = useSignal(0);
  const at = drawn.value;
  useLayoutEffect(() => {
    if (settle && at > 0) layOut(document.body);
  }, [at, settle]);
  useEffect(() => {
    if (at >= most) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => drawn.value++, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [at, most]);
  return at;
}

/**
 * One row per feature: its number, type, string and length. Only the rows
 * on screen are in the page, and only they are asked of the data worker.
 */
export function StringList(): JSX.Element | null {
  // After the summary and the facts of a file: see useFrames.
  return useFrames(2) < 2 ? null : <Rows />;
}

/** Its children, a number of frames after it is first there: see useFrames. */
export function Later(props: { after: number; children: ComponentChildren }): JSX.Element | null {
  return useFrames(props.after) < props.after ? null : <>{props.children}</>;
}

function Rows(): JSX.Element | null {
  const d = doc.value;
  const scroller = useRef<HTMLDivElement>(null);
  const top = useSignal(0);
  // What tokens.css and the height set below make them. Reading them from
  // the page when the list is first there would lay the whole panel out in
  // that task, and the observer says it when they turn out different.
  const rowHeight = useSignal(matchMedia('(pointer: coarse)').matches ? 44 : 36);
  const viewHeight = useSignal(Math.min(doc.peek()?.features ?? 0, ROWS_SHOWN) * rowHeight.peek());
  // Goes up when rows arrive, so the list draws them.
  const arrived = useSignal(0);
  // The row whose string is shown whole, and how much taller that makes it.
  const open = useSignal<number | null>(null);
  const extra = useSignal(0);
  const pages = useRef<Pages>({ stamp: -1, rows: new Map(), asked: new Set() });
  // Set when the keyboard moved the selection: the focus follows it.
  const follow = useRef(false);

  const features = d?.features ?? 0;
  const stamp = d?.stamp ?? -1;
  if (pages.current.stamp !== stamp) {
    // Other strings: what was fetched is about the old ones.
    pages.current = { stamp, rows: new Map(), asked: new Set() };
  }

  const h = rowHeight.value;
  const view = viewHeight.value;
  const opened = open.value !== null && open.value < features ? open.value : null;
  const more = opened === null ? 0 : extra.value;
  const total = features * h + more;
  const space = Math.min(total, MAX_HEIGHT);
  const scale = total > space && space > view ? (total - view) / (space - view) : 1;
  // Where the top of what shows is, in the list as it would be at full height.
  const offset = top.value * scale;
  const yOf = (row: number): number => row * h + (opened !== null && row > opened ? more : 0);
  const rowAt = (y: number): number => {
    if (opened !== null && y >= (opened + 1) * h) {
      return y < (opened + 1) * h + more ? opened : Math.floor((y - more) / h);
    }
    return Math.floor(y / h);
  };
  const first = Math.max(0, rowAt(offset) - OVERSCAN);
  const last = Math.min(features, rowAt(offset + view) + 1 + OVERSCAN);

  const reveal = (row: number): void => {
    const el = scroller.current;
    if (!el) return;
    const y = yOf(row);
    if (y >= offset && y + h <= offset + view) return;
    const to = Math.max(0, Math.min(total - view, y - (view - h) / 2));
    el.scrollTop = to / scale;
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = (): void => {
      viewHeight.value = el.clientHeight;
      rowHeight.value = parseFloat(getComputedStyle(el).getPropertyValue('--row-h')) || 36;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The rows that show, and the ones around them, in pages.
  useEffect(() => {
    const p = pages.current;
    for (let page = Math.floor(first / PAGE); page * PAGE < last; page++) {
      if (p.asked.has(page)) continue;
      p.asked.add(page);
      void data.rows(page * PAGE, (page + 1) * PAGE).then((rows) => {
        if (pages.current !== p) return;
        p.rows.set(page, rows);
        // A long scroll leaves pages behind. Keep the ones near this one.
        if (p.rows.size > 40) {
          for (const key of p.rows.keys()) {
            if (Math.abs(key - page) > 20) {
              p.rows.delete(key);
              p.asked.delete(key);
            }
          }
        }
        arrived.value++;
      });
    }
  });

  // Rows that arrive are laid out in the task that brought them, not in
  // the frame after it: see useFrames. They are in a box of their own
  // (contain: strict), so this is their layout and little else. The first
  // ones a list ever gets are the costly ones, so those come in two
  // halves, a frame apart.
  const have = arrived.value;
  const half = useSignal(true);
  const halved = half.value;
  useLayoutEffect(() => {
    if (have > 0) layOut(scroller.current);
    if (have === 0 || !halved) return;
    const frame = requestAnimationFrame(() => setTimeout(() => (half.value = false), 0));
    return () => cancelAnimationFrame(frame);
  }, [have, halved]);

  // How tall the open string is, once it is drawn.
  useLayoutEffect(() => {
    const full = scroller.current?.querySelector<HTMLElement>('.row__full');
    const height = full ? full.offsetHeight : 0;
    if (height !== extra.value) extra.value = height;
  });

  // The focus goes with a selection the keyboard moved.
  useLayoutEffect(() => {
    if (!follow.current) return;
    const row = selected.peek();
    const button = scroller.current?.querySelector<HTMLElement>(`[data-row="${row}"] .row__main`);
    if (button) {
      button.focus({ preventScroll: true });
      follow.current = false;
    }
  });

  // A row picked on the map is brought into view, and so is the selection
  // when the list appears.
  useSignalEffect(() => {
    // Read, so that this runs again for each pick on the map.
    if (revealed.value < 0) return;
    const row = selected.peek();
    if (row !== null) requestAnimationFrame(() => reveal(row));
  });

  if (!d) return null;

  const current = selected.value;
  const tabStop =
    current !== null && current >= first && current < last ? current : Math.max(0, rowAt(offset));

  const onKey = (e: KeyboardEvent): void => {
    const step =
      e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowUp'
          ? -1
          : e.key === 'PageDown'
            ? ROWS_SHOWN
            : e.key === 'PageUp'
              ? -ROWS_SHOWN
              : e.key === 'Home'
                ? -features
                : e.key === 'End'
                  ? features
                  : 0;
    if (step === 0 || !(e.target instanceof HTMLElement) || !e.target.closest('.row__main')) return;
    e.preventDefault();
    const from = current ?? tabStop;
    const row = Math.max(0, Math.min(features - 1, from + step));
    follow.current = true;
    select(row, 'list');
    reveal(row);
  };

  const rows: JSX.Element[] = [];
  for (let row = first; row < last; row++) {
    const r =
      halved && row - first >= FIRST_HALF
        ? undefined
        : pages.current.rows.get(Math.floor(row / PAGE))?.[row % PAGE];
    const isOpen = opened === row;
    const chosen = current === row;
    const string = r?.string ?? null;
    rows.push(
      <div
        key={row}
        class="row"
        role="listitem"
        data-row={row}
        data-selected={chosen || undefined}
        style={{ transform: `translateY(${yOf(row) - offset + top.value}px)` }}
      >
        <div class="row__line">
          <button
            class="row__main"
            type="button"
            aria-current={chosen ? 'true' : undefined}
            tabIndex={row === tabStop ? 0 : -1}
            onClick={() => select(row, 'list')}
          >
            <span class="row__n">{row + 1}</span>
            <span class="row__type" title={r ? (r.type ?? 'No geometry') : undefined}>
              {r ? (r.type ? TAG[r.type] : '-') : ''}
            </span>
            {string !== null ? (
              <span class="row__string">{string}</span>
            ) : (
              <span class="row__string row__string--none">
                {r ? (r.type ? 'no string at these options' : 'no geometry') : ''}
              </span>
            )}
            <span class="row__chars">{r && string !== null ? n(r.chars) : ''}</span>
          </button>
          <button
            class="row__act"
            type="button"
            aria-label={`${isOpen ? 'Hide' : 'Show'} all of string ${row + 1}`}
            aria-expanded={isOpen}
            disabled={string === null}
            tabIndex={row === tabStop ? 0 : -1}
            onClick={() => (open.value = isOpen ? null : row)}
          >
            <Icon name="chevron" size={14} />
          </button>
          <Copy
            class="row__act"
            bare
            label={`Copy string ${row + 1}`}
            disabled={string === null}
            tabIndex={row === tabStop ? 0 : -1}
            text={
              r && string !== null && r.chars === string.length
                ? string
                : () => data.form(row, 'string')
            }
          />
        </div>
        {isOpen && r && string !== null && (
          <div class="row__full">
            {string}
            {r.chars > string.length && (
              <span class="row__cut">
                The first {n(ROW_STRING)} of {n(r.chars)} characters. Copy takes all of them.
              </span>
            )}
          </div>
        )}
      </div>,
    );
  }

  return (
    <div class="list" style={{ '--n-w': `${String(features).length}ch` }}>
      <div class="list__head" aria-hidden="true">
        <span class="row__n">#</span>
        <span>Type</span>
        <span>String</span>
        <span class="row__chars">Length</span>
      </div>
      <div
        class="list__rows"
        ref={scroller}
        role="list"
        // Read here so that the list is drawn again when rows arrive.
        data-arrived={arrived.value}
        aria-label={`${count(features, 'string')}, one per feature`}
        style={{
          height: `${Math.min(features, ROWS_SHOWN) * h + (features <= ROWS_SHOWN ? more : 0)}px`,
        }}
        onScroll={(e) => (top.value = e.currentTarget.scrollTop)}
        onKeyDown={onKey}
      >
        <div class="list__space" style={{ height: `${space}px` }}>
          {rows}
        </div>
      </div>
    </div>
  );
}

// What is under the strings.

// Which folds are open. Here and not in the components, so a fold stays as
// it was left when the tab or the document changes.
const sizesOpen = signal(true);
const binaryOpen = signal(false);
const limitsOpen = signal(false);

// What one degree's decimal is on the ground, by number of decimals.
const GROUND = ['111 km', '11 km', '1 km', '110 m', '11 m', '1 m', '10 cm', '1 cm', '1 mm'];

/** One sentence or two about what the options that are set mean. */
function meaning(o: Options): string {
  const parts = [
    `${count(o.precision, 'decimal')}: about ${GROUND[o.precision] ?? 'less than a millimetre'}.`,
  ];
  if (o.precision > 7) parts.push('Above 7 a string uses wide integers and gets longer.');
  if (o.check === 'short') parts.push('The short check adds 2 characters and catches most damage.');
  if (o.check === 'full') {
    parts.push('The full check adds 6 characters and catches every single wrong character.');
  }
  if (o.encoder === 'speed') {
    parts.push(
      'The speed encoder skips the costly predictors: faster, and 0 to 23% larger by the kind of data.',
    );
  }
  if (o.encoder === 'size') {
    parts.push(
      'The size encoder is the canonical one: every implementation writes the same string. About 1% smaller, 5 to 17 times slower.',
    );
  }
  return parts.join(' ');
}

interface Choice {
  value: string;
  label: string;
}

function Select(props: {
  id: string;
  label: string;
  value: string;
  choices: Choice[];
  onPick: (value: string) => void;
}): JSX.Element {
  return (
    <div class="opt">
      <label class="opt__label" for={props.id}>
        {props.label}
      </label>
      <span class="select">
        <select
          id={props.id}
          value={props.value}
          onChange={(e) => props.onPick(e.currentTarget.value)}
        >
          {props.choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

const PRECISIONS: Choice[] = Array.from({ length: MAX_PRECISION + 1 }, (_, p) => ({
  value: String(p),
  label: String(p),
}));
const SAME: Choice = { value: '', label: 'same' };
const words = (list: readonly string[]): Choice[] => list.map((v) => ({ value: v, label: v }));

function Limit(props: {
  id: string;
  label: string;
  value: number | null;
  standard: number;
  onSet: (value: number | null) => void;
}): JSX.Element {
  const bad = useSignal(false);
  return (
    <div class="opt">
      <label class="opt__label" for={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        class="input"
        type="text"
        inputMode="numeric"
        autocomplete="off"
        placeholder={n(props.standard)}
        value={props.value === null ? '' : String(props.value)}
        aria-invalid={bad.value}
        onInput={(e) => {
          const text = e.currentTarget.value.replace(/[\s,._]/g, '');
          bad.value = text !== '' && !/^\d{1,15}$/.test(text);
          if (!bad.value) props.onSet(text === '' ? null : Number(text));
        }}
      />
    </div>
  );
}

/** `all` is false for the frame in which only the selects are drawn: see useFrames. */
function OptionsForm({ d, all }: { d: Summary; all: boolean }): JSX.Element {
  const o = options.value;
  return (
    <section class="options" aria-label="Options">
      <div class="options__row">
        <Select
          id="opt-precision"
          label="Precision"
          value={String(o.precision)}
          choices={PRECISIONS}
          onPick={(v) => setOptions({ precision: Number(v) })}
        />
        <Select
          id="opt-check"
          label="Check"
          value={o.check}
          choices={words(CHECKS)}
          onPick={(v) => setOptions({ check: v as Check })}
        />
        <Select
          id="opt-encoder"
          label="Encoder"
          value={o.encoder}
          choices={words(ENCODERS)}
          onPick={(v) => setOptions({ encoder: v as Encoder })}
        />
      </div>
      {d.hasZ && (
        <div class="options__row">
          <Select
            id="opt-z"
            label="Z precision"
            value={o.zPrecision === null ? '' : String(o.zPrecision)}
            choices={[SAME, ...PRECISIONS]}
            onPick={(v) => setOptions({ zPrecision: v === '' ? null : Number(v) })}
          />
          {d.hasM && (
            <Select
              id="opt-m"
              label="M precision"
              value={o.mPrecision === null ? '' : String(o.mPrecision)}
              choices={[SAME, ...PRECISIONS]}
              onPick={(v) => setOptions({ mPrecision: v === '' ? null : Number(v) })}
            />
          )}
        </div>
      )}
      <p class="hint" id="options-hint">
        {meaning(o)}
      </p>
      {all && <Limits />}
    </section>
  );
}

function Limits(): JSX.Element {
  const o = options.value;
  return (
    <details
      class="fold fold--inner"
      data-fold="limits"
      open={limitsOpen.value}
      onToggle={(e) => (limitsOpen.value = e.currentTarget.open)}
    >
      <summary>
        <Icon name="chevron" size={14} />
        Decoder limits
      </summary>
      <div class="fold__body">
        <p class="hint">
          What the decoder is told when it reads a string you paste. A string over a limit is
          refused with LIMIT_EXCEEDED before the work is done. Empty is the default of the format.
        </p>
        <div class="options__row options__row--two">
          <Limit
            id="opt-max-length"
            label="Most characters"
            value={o.maxLength}
            standard={DEFAULT_MAX_LENGTH}
            onSet={(v) => setOptions({ maxLength: v })}
          />
          <Limit
            id="opt-max-positions"
            label="Most positions"
            value={o.maxPositions}
            standard={DEFAULT_MAX_POSITIONS}
            onSet={(v) => setOptions({ maxPositions: v })}
          />
        </div>
        <label class="tick">
          <input
            type="checkbox"
            checked={o.requireCheck}
            onChange={(e) => setOptions({ requireCheck: e.currentTarget.checked })}
          />
          <span>Require a check: refuse a string that has none</span>
        </label>
      </div>
    </details>
  );
}

/** A string in a box of its own, with a button that copies it and something to do with it. */
function Strip(props: {
  text: string;
  /** All of the string, when `text` is only its start. */
  all: () => Promise<string | null>;
  children: JSX.Element;
}): JSX.Element {
  const cut = props.text.length >= FORM_TEXT;
  return (
    <span class="strip">
      <code class="strip__text">
        {props.text}
        {cut && '...'}
      </code>
      <Copy text={cut ? props.all : props.text} label="this string" />
      {props.children}
    </span>
  );
}

/**
 * For strings shown as they were pasted: what settings they have, whether
 * they are the canonical spelling, and the two ways to write them again.
 */
function Given({ d, seen }: { d: Summary; seen: Inspection | null }): JSX.Element | null {
  const s = d.sizes;
  if (d.features === 1) {
    if (!seen) return null;
    return (
      <div class="message message--stack" data-given>
        <Icon name="info" />
        <div class="message__text">
          <p>
            This string is at its own settings: {settingsText(seen.settings)}.{' '}
            {seen.canonical === undefined
              ? "It's the canonical string for its geometry at those settings."
              : "It isn't the canonical string for its geometry at those settings. An encoder has a few choices to make, and the canonical one makes them this way:"}
          </p>
          {seen.canonical !== undefined && (
            <Strip text={seen.canonical} all={() => data.form(seen.row, 'canonical')}>
              <button class="text-button text-button--go" type="button" onClick={useCanonical}>
                Use the canonical string
              </button>
            </Strip>
          )}
          {seen.atOptions !== undefined && (
            <>
              <p>At the options below it would be:</p>
              <Strip text={seen.atOptions} all={() => data.form(seen.row, 'atOptions')}>
                <button class="text-button text-button--go" type="button" onClick={writeAgain}>
                  Write it at the options
                </button>
              </Strip>
            </>
          )}
          {seen.atOptionsRefused !== undefined && (
            <p>The encoder refuses it at the options below. It says: {seen.atOptionsRefused}.</p>
          )}
        </div>
      </div>
    );
  }
  if (!s) return null;
  const off = s.nonCanonical ?? 0;
  return (
    <div class="message message--stack" data-given>
      <Icon name="info" />
      <div class="message__text">
        <p>
          {count(d.features, 'string')}, each at its own settings.{' '}
          {off === 0
            ? 'Each is the canonical string for its geometry at its own settings.'
            : `${off === 1 ? "1 isn't" : `${n(off)} aren't`} the canonical string for ${off === 1 ? 'its' : 'their'} geometry at ${off === 1 ? 'its' : 'their'} own settings: number ${n((s.firstNonCanonical ?? 0) + 1)}${off === 1 ? '' : ' is the first'}.`}
        </p>
        <p class="message__actions">
          {off > 0 && (
            <button class="text-button text-button--go" type="button" onClick={useCanonical}>
              Use the canonical strings
            </button>
          )}
          <button class="text-button text-button--go" type="button" onClick={writeAgain}>
            Write them at the options
          </button>
        </p>
      </div>
    </div>
  );
}

/** The one string a document is shown as. */
type One = Whole & { ok: true };

/**
 * Characters, bytes and GeoJSON, plain and through gzip, and the same by
 * geometry type. `w` is the one string the document is shown as, and null
 * while that is written: the numbers are that string's. With a string per
 * feature it is undefined.
 */
function Sizes({ d, w }: { d: Summary; w: One | null | undefined }): JSX.Element {
  const whole = w !== undefined;
  // A long string comes before its sizes are counted.
  const s = (whole ? (w?.jsonChars == null ? null : w) : d.sizes) as Pick<
    NonNullable<Summary['sizes']>,
    'chars' | 'jsonChars' | 'bytes' | 'gzip'
  > | null;
  const zip = s?.gzip ?? null;
  const noZip = typeof CompressionStream !== 'function';
  const types = !whole && d.sizes ? TYPE_NAMES.filter((t) => d.sizes?.byType[t]) : [];
  const single = whole || d.features === 1;
  return (
    <details
      class="fold"
      data-fold="sizes"
      open={sizesOpen.value}
      onToggle={(e) => (sizesOpen.value = e.currentTarget.open)}
    >
      <summary>
        <Icon name="chevron" size={14} />
        Sizes
        <span class="fold__more">
          {s ? `${share(s.chars, s.jsonChars)} of GeoJSON` : 'counting'}
        </span>
      </summary>
      <div class="fold__body">
        {!s ? (
          <p class="hint" role="status">
            Counting the {whole ? 'string' : 'strings'}:{' '}
            {Math.round(((whole ? w && wholing.value : sizing.value) ?? 0) * 100)}%.
          </p>
        ) : (
          <>
            <table class="sizes">
              <thead>
                <tr>
                  <td />
                  <th scope="col">Characters</th>
                  <th scope="col">Gzipped, bytes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">geotini</th>
                  <td>{n(s.chars)}</td>
                  <td>{zip ? n(zip.strings) : noZip ? '-' : '...'}</td>
                </tr>
                <tr>
                  <th scope="row">GeoJSON</th>
                  <td>{n(s.jsonChars)}</td>
                  <td>{zip ? n(zip.json) : noZip ? '-' : '...'}</td>
                </tr>
                <tr class="sizes__share">
                  <th scope="row">geotini of GeoJSON</th>
                  <td>{share(s.chars, s.jsonChars)}</td>
                  <td>{zip ? share(zip.strings, zip.json) : ''}</td>
                </tr>
              </tbody>
            </table>
            <p class="hint">
              GeoJSON here is the same {single ? 'geometry' : 'geometries'}, minified, with the
              numbers the {single ? 'string holds' : 'strings hold'}. Properties are in neither.
              Gzipped is {single ? 'that text' : 'all of them, one per line,'} through gzip
              {noZip ? ', which this browser has no way to do here' : ''}.{' '}
              {single ? "As a binary value it's" : "As binary values they're"}{' '}
              {count(s.bytes, 'byte')}, {share(s.bytes, s.chars)} of the characters.
              {whole &&
                d.sizes &&
                ` A string per feature is ${count(d.sizes.chars, 'character')} in all.`}
            </p>
            {!whole && (types.length > 1 || d.features > 1) && (
              <table class="sizes sizes--types">
                <thead>
                  <tr>
                    <th scope="col">Type</th>
                    <th scope="col">Features</th>
                    <th scope="col">geotini</th>
                    <th scope="col">GeoJSON</th>
                    <th scope="col">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {types.map((t) => {
                    const of = d.sizes?.byType[t];
                    return (
                      of && (
                        <tr key={t}>
                          <th scope="row">{t}</th>
                          <td>{n(of.features)}</td>
                          <td>{n(of.chars)}</td>
                          <td>{n(of.jsonChars)}</td>
                          <td>{share(of.chars, of.jsonChars)}</td>
                        </tr>
                      )
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </details>
  );
}

const FORMS: { form: Form; label: string; of: (i: Inspection) => string }[] = [
  { form: 'hex', label: 'Hex', of: (i) => i.hex },
  { form: 'base64', label: 'Base64', of: (i) => i.base64 },
  { form: 'string', label: 'String', of: (i) => i.string },
];

/**
 * The binary value of one feature, as hex and as base64, next to its
 * string. With `whole`, of the document's one string.
 */
function Binary(props: { d: Summary; seen: Inspection | null; whole: boolean }): JSX.Element {
  const { d, seen, whole } = props;
  const row = selected.value ?? 0;
  const many = d.features > 1 && !whole;
  return (
    <details
      class="fold"
      data-fold="binary"
      open={binaryOpen.value}
      onToggle={(e) => (binaryOpen.value = e.currentTarget.open)}
    >
      <summary>
        <Icon name="chevron" size={14} />
        Binary value
        {seen && <span class="fold__more">{count(seen.bytes, 'byte')}</span>}
      </summary>
      <div class="fold__body">
        <p class="hint">
          The same bits, 8 to a byte where a string has 6 to a character. It's for a database column
          or a binary message. In a URL or in JSON, use the string.
        </p>
        {!seen ? (
          <p class="hint" role="status">
            {many ? `Feature ${n(row + 1)} has no string.` : 'There is no string.'}
          </p>
        ) : (
          <>
            <p class="binary__size">
              {many && `Feature ${n(seen.row + 1)} of ${n(d.features)}: `}
              {count(seen.bytes, 'byte')} against {count(seen.chars, 'character')} as a string,{' '}
              {share(seen.bytes, seen.chars)}.
            </p>
            <ul class="forms">
              {FORMS.map((f) => (
                <li class="form" key={f.form} data-form={f.form}>
                  <span class="form__label">{f.label}</span>
                  <code class="form__value">{f.of(seen)}</code>
                  <Copy
                    bare
                    class="row__act"
                    label={`Copy the ${f.label.toLowerCase()}`}
                    text={
                      seen.cut
                        ? () =>
                            whole
                              ? data.one(f.form as 'hex' | 'base64' | 'string')
                              : data.form(seen.row, f.form)
                        : f.of(seen)
                    }
                  />
                </li>
              ))}
            </ul>
            <p class="hint">
              {seen.cut && 'Only the start of each is shown. Copy takes all of it. '}
              {many &&
                selected.value === null &&
                'Select a feature in the list or on the map to see its value. '}
              Paste a value as hex or base64 into the box and it's read back into this string.
            </p>
          </>
        )}
      </div>
    </details>
  );
}

/**
 * Everything under the strings of the geotini tab: the note about pasted
 * strings, what the encoder refused, the options, the sizes and the binary
 * form.
 */
export function Below(): JSX.Element | null {
  const d = doc.value;
  // After the summary and the list, a part per frame: see useFrames.
  const frames = useFrames(6, true);
  // One feature looked at closely: the selected one for the binary view,
  // the only one for the note about a pasted string.
  const seen = useSignal<Inspection | null>(null);
  // The document as one string: then that string is the one looked at,
  // once it is written, and it has no row. A document that has no single
  // string is here as it is with a string per feature.
  const w = one.value;
  const whole = mode.value === 'whole' && w?.ok !== false;
  // What is said about one string is in a chunk of its own, with the choice.
  const W = wholeUi.value;
  const row = whole ? -1 : (selected.value ?? 0);
  const stamp = d?.stamp ?? -1;
  const wanted =
    d !== null && (binaryOpen.value ? !whole || w !== null : d.given && d.features === 1);
  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    void (row < 0 ? data.one<Inspection | null>('inspect') : data.inspect(row)).then(
      (inspection) => {
        if (!stale) seen.value = inspection;
      },
    );
    return () => {
      stale = true;
    };
  }, [wanted, row, stamp]);
  if (!d || frames < 3) return null;
  // What was fetched is about these strings and this row, or it isn't shown.
  const current = seen.value?.stamp === stamp && seen.value.row === row ? seen.value : null;
  const s = d.sizes;
  // Features the encoder refused, as opposed to ones with nothing to encode.
  const refused = s && !whole ? s.skipped - d.empty : 0;
  return (
    <>
      {d.given && (whole ? W && <W.Given /> : <Given d={d} seen={current} />)}
      {refused > 0 && (
        <p class="message" data-refused>
          <Icon name="info" />
          <span class="message__text">
            {d.features === 1
              ? 'This geometry has no geotini string at these options.'
              : `${count(refused, 'feature has', 'features have')} no geotini string at these options.`}{' '}
            The encoder says: {s?.refused}.
          </span>
        </p>
      )}
      <OptionsForm d={d} all={frames > 3} />
      <div class="folds">
        {frames > 4 && <Sizes d={d} w={whole ? w : undefined} />}
        {frames > 5 && <Binary d={d} seen={current} whole={whole} />}
      </div>
    </>
  );
}
