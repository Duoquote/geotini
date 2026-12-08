// The table of features: a row per feature, a column per property. A chunk
// of its own that loads when its tab is first opened.
//
// Only the rows on screen are in the page, and only they are asked of the
// data worker, 50 at a time. A cell is edited in place, and what is typed
// says what it is (ui/cells.ts). Selecting a row selects the feature on the
// map and in the list of strings.

import { signal, useSignal, useSignalEffect } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import * as data from '../data/client.ts';
import { SORT_LIMIT, type Row, type TypeName } from '../data/types.ts';
import { removeSelected } from '../state/drawing.ts';
import { columns as askColumns, edit, order as askOrder, pick, refused } from '../state/edits.ts';
import { doc, loads, revealed, select, selected } from '../state/store.ts';
import { isPhone } from '../state/ui.ts';
import '../styles/table.css';
import { editable, kind, shown, typed } from './cells.ts';
import { count, n } from './format.ts';
import { Glyph } from './Glyph.tsx';
import { snap } from './sheet.ts';

const PAGE = 50;
const OVERSCAN = 4;
// Browsers stop laying out somewhere past ten million pixels. A table
// taller than this is scrolled in proportion.
const MAX_HEIGHT = 8_000_000;
// How many property columns show before any are picked. The rest are in
// the Columns menu.
const CAP = 8;

const TAG: Record<TypeName, string> = {
  Point: 'Pt',
  MultiPoint: 'MPt',
  LineString: 'Ln',
  MultiLineString: 'MLn',
  Polygon: 'Pg',
  MultiPolygon: 'MPg',
  GeometryCollection: 'GC',
};

// What the table was set to. Here and not in the component, so it is the
// same table when the tab is opened again, and another document starts
// from nothing.
/** The panel is as wide as the table wants, on a screen that has the room. */
export const wide = signal(false);
const chosen = signal<string[] | null>(null);
const added = signal<string[]>([]);
const sort = signal<{ key: string; desc: boolean } | null>(null);
// How wide each column is, in px, once rows of it have been seen. A width
// only grows: a longer value that scrolls into view makes room for itself,
// and the columns never close up again under the hand.
const widths = new Map<string, number>();
// A column fits its name and the longest value seen so far, at 8 px a
// character, which is what the widest of the monospace fonts takes at
// 13 px. Text over 30 characters is cut, and all of it is in the title.
const widthOf = (chars: number): number => Math.min(256, Math.max(88, 8 * chars + 16));
// Another document: its columns are others.
loads.subscribe(() => {
  chosen.value = null;
  added.value = [];
  sort.value = null;
  widths.clear();
});
wide.subscribe((on) => document.querySelector('.app')?.classList.toggle('app--wide', on));

interface Editing {
  row: number;
  key: string;
  text: string;
  error: string | null;
}

interface Pages {
  /** What the rows are of: the strings' stamp and the order. */
  of: string;
  rows: Map<number, Row[]>;
  asked: Set<number>;
  /** The properties of each row that was read, parsed. */
  parsed: Map<number, Record<string, unknown>>;
}

const propsOf = (pages: Pages, r: Row): Record<string, unknown> => {
  let p = pages.parsed.get(r.row);
  if (!p) {
    try {
      p = JSON.parse(r.properties) as Record<string, unknown>;
    } catch {
      p = {};
    }
    pages.parsed.set(r.row, p);
  }
  return p;
};

export function Table(): JSX.Element {
  const d = doc.value;
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const top = useSignal(0);
  const rowHeight = useSignal(matchMedia('(pointer: coarse)').matches ? 44 : 36);
  const viewHeight = useSignal(400);
  const arrived = useSignal(0);
  // Which sides have columns out of sight: 1 under the numbers, 2 past the
  // right edge.
  const more = useSignal(0);
  // How many px of the columns show at a time, beside the numbers.
  const room = useSignal(0);
  const keys = useSignal<[string, number][] | null>(null);
  // The rows in the order of a column, and which column and way that is.
  const ordered = useSignal<{ by: string; rows: Uint32Array } | null>(null);
  const cell = useSignal<Editing | null>(null);
  // The name being typed for a new property, or null.
  const naming = useSignal<string | null>(null);
  const pages = useRef<Pages>({ of: '', rows: new Map(), asked: new Set(), parsed: new Map() });

  const features = d?.features ?? 0;
  const revision = d?.revision ?? 0;
  const stamp = d?.stamp ?? 0;
  const sorting = features <= SORT_LIMIT ? sort.value : null;
  // While another order is on its way, the table stays in the one it has.
  const had = sorting ? ordered.value : null;
  const order = had?.rows.length === features ? had.rows : null;

  // On a phone the table takes the whole sheet: half a screen is three rows.
  useEffect(() => {
    if (isPhone.peek() && snap.peek() !== 'full') snap.value = 'full';
    return () => {
      wide.value = false;
    };
  }, []);

  // The property names, again whenever the document changes.
  useEffect(() => {
    let stale = false;
    void askColumns().then((c) => {
      if (stale || !c) return;
      keys.value = c.keys;
      // A name added here is the document's once a feature has it.
      const known = new Set(c.keys.map((k) => k[0]));
      if (added.peek().some((k) => known.has(k))) {
        added.value = added.peek().filter((k) => !known.has(k));
      }
    });
    return () => {
      stale = true;
    };
  }, [revision]);

  // The order of the rows, when a column sorts them. It is asked for again
  // when features come or go, and not when a value changes: a row doesn't
  // jump away from under the hand that edits it.
  const sortKey = sorting ? `${sorting.key} ${sorting.desc}` : '';
  useEffect(() => {
    if (!sorting) {
      ordered.value = null;
      return;
    }
    let stale = false;
    void askOrder(sorting.key, sorting.desc).then((rows) => {
      if (!stale) ordered.value = rows && { by: sortKey, rows };
    });
    return () => {
      stale = true;
    };
  }, [sortKey, features]);

  const inOrder = order && had ? had.by : '';
  const of = `${stamp} ${inOrder}`;
  if (pages.current.of !== of) {
    // Other rows. After an edit the ones that are here stay until theirs
    // arrive, so the table doesn't blink. In another order they are other
    // features, and go.
    const kept = pages.current.of.endsWith(` ${inOrder}`)
      ? pages.current.rows
      : new Map<number, Row[]>();
    pages.current = { of, rows: kept, asked: new Set(), parsed: new Map() };
  }

  const h = rowHeight.value;
  const view = viewHeight.value;
  const total = features * h;
  const space = Math.min(total, MAX_HEIGHT);
  const scale = total > space && space > view ? (total - view) / (space - view) : 1;
  const offset = top.value * scale;
  const first = Math.max(0, Math.floor(offset / h) - OVERSCAN);
  const last = Math.min(features, Math.floor((offset + view) / h) + 1 + OVERSCAN);

  const edges = (): void => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft;
    // A scrollbar that takes room of its own says there is more that way,
    // and the fade would lie over it.
    const bar = el.offsetHeight - el.clientHeight > 4;
    more.value = (left > 1 ? 1 : 0) | (!bar && left + el.clientWidth < el.scrollWidth - 1 ? 2 : 0);
    room.value =
      el.clientWidth - (el.querySelector('.tcell--n')?.getBoundingClientRect().width ?? 0);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = (): void => {
      viewHeight.value = el.clientHeight;
      rowHeight.value = parseFloat(getComputedStyle(el).getPropertyValue('--row-h')) || 36;
      edges();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [d !== null]);
  // Other columns, or rows that made one wider: other edges. After every
  // render, since each one changed the table and it is laid out before the
  // next frame either way.
  useLayoutEffect(edges);
  // Another document starts at its first row and its first column.
  const loaded = loads.value;
  useLayoutEffect(() => scroller.current?.scrollTo(0, 0), [loaded]);

  // The rows that show, in pages.
  useEffect(() => {
    const p = pages.current;
    for (let page = Math.floor(first / PAGE); page * PAGE < last; page++) {
      if (p.asked.has(page)) continue;
      p.asked.add(page);
      const from = page * PAGE;
      const to = Math.min(features, from + PAGE);
      const asked = order
        ? pick([...order.subarray(from, to)]).then((rows) => rows ?? [])
        : data.rows(from, to);
      void asked.then((rows) => {
        if (pages.current !== p) return;
        p.rows.set(page, rows);
        for (const r of rows) p.parsed.delete(r.row);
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

  /** Where a row is in the table, which isn't its number when a column sorts it. */
  const placeOf = (row: number): number => (order ? order.indexOf(row) : row);
  const reveal = (row: number): void => {
    const el = scroller.current;
    const at = placeOf(row);
    if (!el || at < 0) return;
    const y = at * h;
    // The head covers the first row's height of what shows.
    if (y >= offset && y + 2 * h <= offset + view) return;
    el.scrollTop = Math.max(0, Math.min(total - view, y - (view - h) / 2)) / scale;
  };
  // A feature picked on the map is brought into view.
  useSignalEffect(() => {
    if (revealed.value < 0) return;
    const row = selected.peek();
    if (row !== null) requestAnimationFrame(() => reveal(row));
  });

  // The cell that is edited has the caret, once.
  const at = cell.value ? `${cell.value.row} ${cell.value.key}` : '';
  useLayoutEffect(() => {
    if (at === '') return;
    input.current?.focus();
    input.current?.select();
  }, [at]);

  if (!d) {
    return (
      <p class="message" data-table-empty>
        <Glyph name="columns" size={16} />
        <span class="message__text">
          Nothing here yet. Draw on the map, paste GeoJSON or open a file, and its features are
          listed here with their properties.
        </span>
      </p>
    );
  }

  const known = (keys.value ?? []).map((k) => k[0]);
  const all = [...known, ...added.value.filter((k) => !known.includes(k))];
  const visible = chosen.value ? chosen.value.filter((k) => all.includes(k)) : all.slice(0, CAP);
  const counts = new Map(keys.value ?? []);
  const sortable = features <= SORT_LIMIT;
  const current = selected.value;

  const rowAt = (place: number): Row | undefined =>
    pages.current.rows.get(Math.floor(place / PAGE))?.[place % PAGE];
  const valueOf = (row: number, key: string): unknown => {
    for (const list of pages.current.rows.values()) {
      const r = list.find((x) => x.row === row);
      if (r) return propsOf(pages.current, r)[key];
    }
    return undefined;
  };

  const commit = (): void => {
    const c = cell.peek();
    if (!c) return;
    if (c.text === editable(valueOf(c.row, c.key))) {
      cell.value = null;
      return;
    }
    const t = typed(c.text);
    if ('error' in t) {
      cell.value = { ...c, error: t.error };
      return;
    }
    cell.value = null;
    void edit(
      'remove' in t
        ? { t: 'property', row: c.row, key: c.key, remove: true }
        : { t: 'property', row: c.row, key: c.key, value: t.value },
    );
  };

  const begin = (row: number, key: string, value: unknown): void => {
    commit();
    if (cell.peek()) return;
    refused.value = null;
    if (selected.peek() !== row) select(row, 'map');
    cell.value = { row, key, text: editable(value), error: null };
  };

  const toggle = (key: string): void => {
    const now = chosen.peek() ?? all.slice(0, CAP);
    // In the document's order, whatever order they were ticked in.
    const next = now.includes(key) ? now.filter((k) => k !== key) : [...now, key];
    chosen.value = all.filter((k) => next.includes(k));
  };

  const addColumn = (): void => {
    const name = (naming.peek() ?? '').trim();
    naming.value = null;
    if (name === '') return;
    if (!all.includes(name)) added.value = [...added.peek(), name];
    if (!visible.includes(name)) chosen.value = [...visible, name];
    // Straight into the cell of the selected feature, or of the first one.
    const row = selected.peek() ?? rowAt(first)?.row ?? 0;
    requestAnimationFrame(() => {
      const el = scroller.current;
      if (el) el.scrollLeft = el.scrollWidth;
      begin(row, name, valueOf(row, name));
      reveal(row);
    });
  };

  const sortBy = (key: string): void => {
    const s = sort.peek();
    sort.value = s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true };
  };

  const onKey = (e: KeyboardEvent): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || !(e.target instanceof HTMLElement) || !e.target.closest('.tcell--n')) return;
    e.preventDefault();
    const from = current === null ? first : placeOf(current);
    const place = Math.max(0, Math.min(features - 1, from + step));
    const row = order ? order[place] : place;
    if (row === undefined) return;
    select(row, 'list');
    reveal(row);
    requestAnimationFrame(() =>
      scroller.current?.querySelector<HTMLElement>(`[data-row="${row}"] .tcell--n`)?.focus(),
    );
  };

  const rows: JSX.Element[] = [];
  // How long the longest value of each column is, among the rows that are here.
  const longest = new Map<string, number>();
  let here = false;
  for (let place = first; place < last; place++) {
    const r = rowAt(place);
    const row = r?.row ?? (order ? (order[place] ?? place) : place);
    const picked = current === row;
    const props = r ? propsOf(pages.current, r) : null;
    if (r) here = true;
    rows.push(
      <div
        key={place}
        class="trow"
        data-row={row}
        data-selected={picked || undefined}
        style={{ transform: `translateY(${place * h - offset + top.value}px)` }}
      >
        <button
          class="tcell tcell--n"
          type="button"
          aria-current={picked ? 'true' : undefined}
          onClick={() => select(row, 'list')}
        >
          {/* The name is made of what is in the button, with the words a
              reader of the screen needs around it: "Feature 1
              Polygon". A label over it would leave the number out of the
              name for someone who speaks to the page. */}
          <span class="sr-only">Feature </span>
          <span>{row + 1}</span>
          {r?.type && <span class="sr-only">{r.type}</span>}
          <span class="tcell__type" aria-hidden="true">
            {r ? (r.type ? TAG[r.type] : '-') : ''}
          </span>
        </button>
        {visible.map((key) => {
          const value = props?.[key];
          const text = shown(value);
          if (text.length > (longest.get(key) ?? 0)) longest.set(key, text.length);
          const editing = cell.value?.row === row && cell.value.key === key ? cell.value : null;
          return editing ? (
            <span class="tcell tcell--edit" key={key}>
              <input
                ref={input}
                class="tcell__input"
                type="text"
                value={editing.text}
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                aria-label={`${key} of feature ${row + 1}`}
                aria-invalid={editing.error !== null}
                onInput={(e) =>
                  (cell.value = { ...editing, text: e.currentTarget.value, error: null })
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commit();
                  else if (e.key === 'Escape') cell.value = null;
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onBlur={commit}
              />
            </span>
          ) : (
            <button
              key={key}
              class={`tcell tcell--${kind(value)}`}
              type="button"
              disabled={!r}
              aria-label={`${key} of feature ${row + 1}: ${value === undefined ? 'none' : text}`}
              // All of a value that may be cut.
              title={text.length > 9 ? text : undefined}
              onClick={() => begin(row, key, value)}
            >
              {text}
            </button>
          );
        })}
      </div>,
    );
  }

  const error = cell.value?.error ?? refused.value;
  const lead = `${String(features).length}ch + 64px`;
  // The rows that are here say how wide a column is, if it wasn't wider yet.
  let sum = 0;
  const sized = visible.map((key) => {
    // Two more than the name, for the arrow of a sort.
    const fits = widthOf(Math.max(key.length + 2, longest.get(key) ?? 0));
    const w = Math.max(fits, widths.get(key) ?? 0);
    if (here) widths.set(key, w);
    sum += w;
    return w;
  });
  // The head and every row take their columns from this one value, so a
  // cell is always under its name.
  const columnsStyle = `calc(${lead}) ${sized.map((w) => `${w}px`).join(' ')}`;
  // Scrolled to its end, the table would stop with a column half under the
  // numbers. So it ends in an empty strip, under a column wide, that takes
  // the end to the next column's edge.
  const over = sum - room.value;
  let end = 0;
  for (const w of sized) if (end < over) end += w;
  // The rows are placed, so they give their box no width: it is told.
  const rowWidth = `calc(${lead} + ${over > 0 && room.value > 0 ? sum + end - over : sum}px)`;
  return (
    <div class="table" data-arrived={arrived.value}>
      <p class="field__label" id="table-label">
        {count(features, 'feature')}, {count(all.length, 'property', 'properties')}
        {visible.length < all.length && `, ${n(visible.length)} shown`}
      </p>
      <div class="table__actions">
        <>
          {all.length > 0 && (
            <details
              class="picker"
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.currentTarget.open = false;
              }}
            >
              <summary class="text-button">
                <Glyph name="columns" size={14} />
                Columns
              </summary>
              <div class="picker__list" role="group" aria-label="Columns shown">
                {all.map((key) => (
                  <label class="picker__row" key={key}>
                    <input
                      type="checkbox"
                      checked={visible.includes(key)}
                      onChange={() => toggle(key)}
                    />
                    <span class="picker__name">{key}</span>
                    <span class="picker__n">{n(counts.get(key) ?? 0)}</span>
                  </label>
                ))}
              </div>
            </details>
          )}
          <button class="text-button" type="button" onClick={() => (naming.value = '')}>
            <Glyph name="plus" size={14} />
            Property
          </button>
          <button
            class="text-button"
            type="button"
            disabled={current === null}
            title={current === null ? 'Select a feature first' : undefined}
            onClick={removeSelected}
          >
            <Glyph name="trash" size={14} />
            Delete
          </button>
          {!isPhone.value && (
            <button
              class="text-button text-button--icon"
              type="button"
              aria-label={wide.value ? 'Make the panel narrow again' : 'Make the panel wide'}
              title={wide.value ? 'Narrow panel' : 'Wide panel'}
              aria-pressed={wide.value}
              onClick={() => (wide.value = !wide.peek())}
            >
              <Glyph name={wide.value ? 'narrow' : 'wide'} size={14} />
            </button>
          )}
        </>
      </div>
      {naming.value !== null && (
        <form
          class="table__new"
          onSubmit={(e) => {
            e.preventDefault();
            addColumn();
          }}
        >
          <label for="new-property">Name of the new property</label>
          <input
            id="new-property"
            type="text"
            value={naming.value}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            ref={(el) => {
              if (el && document.activeElement !== el && naming.peek() === '') el.focus();
            }}
            onInput={(e) => (naming.value = e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') naming.value = null;
            }}
          />
          <button class="text-button text-button--go" type="submit">
            Add
          </button>
          <button class="text-button" type="button" onClick={() => (naming.value = null)}>
            Cancel
          </button>
        </form>
      )}
      {/* The box around the rows doesn't scroll, so it can say at its edges
          that there are more columns that way. */}
      <div
        class="gridbox"
        data-left={more.value & 1 || undefined}
        data-right={more.value & 2 || undefined}
        style={{ '--cols': columnsStyle, '--row-w': rowWidth, '--n-w': 'calc(' + lead + ')' }}
      >
        <div
          class="grid"
          ref={scroller}
          role="group"
          aria-labelledby="table-label"
          onScroll={(e) => {
            top.value = e.currentTarget.scrollTop;
            edges();
          }}
          onKeyDown={onKey}
        >
          <div class="trow trow--head">
            <span class="tcell tcell--n">
              <span>#</span>
              <span class="tcell__type">Type</span>
            </span>
            {visible.map((key) => {
              const by = sorting?.key === key ? sorting : null;
              // No key: a browser that has come to rest at a column stays
              // with its element when the columns change. Kept by its name,
              // a column that others are put in front of took the view along.
              return (
                <button
                  class="tcell tcell--head"
                  type="button"
                  data-sort={by ? (by.desc ? 'descending' : 'ascending') : undefined}
                  disabled={!sortable}
                  title={
                    sortable
                      ? `Sort by ${key}`
                      : `${key}. Sorting is off above ${n(SORT_LIMIT)} features`
                  }
                  onClick={() => sortBy(key)}
                >
                  <span class="tcell__name">{key}</span>
                  {by && <Glyph name={by.desc ? 'down' : 'up'} size={12} />}
                </button>
              );
            })}
          </div>
          <div class="grid__space" style={{ height: `${space}px` }}>
            {rows}
          </div>
        </div>
      </div>
      {error !== null && (
        <p class="message message--error" role="alert" data-table-error>
          <span class="message__text">{error}</span>
        </p>
      )}
      {/* Not before the names are counted: a big file takes a moment. */}
      {keys.value && all.length === 0 && (
        <p class="table__note">
          These features have no properties. Property adds one to the feature that is selected.
        </p>
      )}
      {!sortable && (
        <p class="table__note">
          Sorting is off for a document of more than {n(SORT_LIMIT)} features. The rows are in the
          document's order.
        </p>
      )}
    </div>
  );
}
