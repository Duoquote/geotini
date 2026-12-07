// The panel: a summary of the document, the tabs, and the open tab's text.
// The same markup is the side column on wide screens and the bottom sheet
// on phones; sheet.ts and app.css make the difference.

import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { describe } from '../codec/convert.ts';
import { examples } from '../state/examples.ts';
import {
  doc,
  edit,
  load,
  loads,
  notice,
  problem,
  tab,
  texts,
  type Format,
} from '../state/store.ts';
import { Icon } from './Icon.tsx';
import { attachSheet, snap } from './sheet.ts';

const TABS: { id: Format; label: string }[] = [
  { id: 'geotini', label: 'geotini' },
  { id: 'geojson', label: 'GeoJSON' },
];

const FIELD: Record<Format, { label: string; many: string; placeholder: string }> = {
  geotini: {
    label: 'geotini string',
    many: 'geotini strings, one per line',
    placeholder: 'Paste a geotini string here. GeoJSON works too.',
  },
  geojson: {
    label: 'GeoJSON',
    many: 'GeoJSON',
    placeholder: 'Paste GeoJSON here: a geometry, a Feature or a FeatureCollection.',
  },
};

const count = (n: number, one: string): string =>
  `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

function Summary(): JSX.Element {
  const d = doc.value;
  if (!d) {
    return (
      <div class="summary">
        <p class="summary__title">Nothing here yet</p>
        <p class="summary__sub summary__sub--wide">Paste GeoJSON or a geotini string.</p>
      </div>
    );
  }
  const percent = (d.chars / d.jsonChars) * 100;
  // In reading order: the first row, then the second.
  return (
    <div class="summary">
      <p class="summary__title">{describe(d)}</p>
      <p class="summary__big">
        {d.chars.toLocaleString('en-US')} <span class="summary__unit">characters</span>
      </p>
      <p class="summary__sub">{count(d.positions, 'position')}</p>
      <p class="summary__sub summary__sub--stat">
        {percent < 1 ? 'under 1' : Math.round(percent)}% of {d.jsonChars.toLocaleString('en-US')} as
        GeoJSON
      </p>
    </div>
  );
}

function Tabs(): JSX.Element {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tab.value === 'geotini' ? 'geojson' : 'geotini';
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
  const copied = useSignal(false);
  const text = texts[format].value;
  const p = problem.value?.format === format ? problem.value : null;
  const n = notice.value?.format === format ? notice.value : null;
  const field = FIELD[format];
  const empty = doc.value === null && text === '';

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

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      copied.value = true;
      setTimeout(() => (copied.value = false), 1500);
    } catch {
      // No clipboard access: select the text, so the keyboard can copy it.
      input.current?.select();
    }
  };

  return (
    <>
      <div class={empty || format === 'geotini' ? 'field field--fit' : 'field'}>
        <div class="field__head">
          <label class="field__label" for={`input-${format}`}>
            {(doc.value?.strings.length ?? 0) > 1 ? field.many : field.label}
          </label>
          <button class="text-button" type="button" disabled={text === ''} onClick={copy}>
            <Icon name={copied.value ? 'check' : 'copy'} size={14} />
            {copied.value ? 'Copied' : 'Copy'}
          </button>
        </div>
        <textarea
          ref={input}
          id={`input-${format}`}
          class={format === 'geojson' ? 'field__input field__input--json' : 'field__input'}
          value={text}
          placeholder={field.placeholder}
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          aria-invalid={p !== null}
          aria-describedby={p ? 'problem' : undefined}
          onInput={(e) => edit(format, e.currentTarget.value)}
        />
      </div>
      {p && (
        <p class="message message--error" id="problem" role="alert">
          <Icon name="alert" />
          <span class="message__text">
            {p.line !== undefined && `Line ${p.line}: `}
            {p.code && <span class="message__code">{p.code} </span>}
            {p.message}
          </span>
        </p>
      )}
      {n && !p && (
        <p class="message" role="status">
          <Icon name="info" />
          <span class="message__text">{n.message}</span>
        </p>
      )}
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
          {empty && <p class="fineprint">Everything runs in your browser. Nothing is uploaded.</p>}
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
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [open, loaded]);

  useEffect(() => {
    const p = panel.current;
    const g = grab.current;
    const app = p?.parentElement;
    if (!p || !g || !app) return;
    return attachSheet(app, p, g);
  }, []);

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
      >
        <Field key={tab.value} format={tab.value} />
      </div>
    </section>
  );
}
