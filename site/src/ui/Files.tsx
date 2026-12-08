// Opening a file: reading it, what the summary says while it is read, the
// question before a big one on a phone, why one didn't open, what it held,
// and the card shown while one is dragged over the page.
//
// A chunk of its own. The first screen is a text box, and most visits never
// open a file: this comes with the first one, with a drag over the page, or
// with the press on Open.

import { batch } from '@preact/signals';
import type { JSX } from 'preact';
import * as data from '../data/client.ts';
import { TYPE_NAMES } from '../data/types.ts';
import {
  asking,
  cancelLoad,
  loadError,
  loading,
  options,
  reading,
  seen,
  wasRead,
  type Source,
  type Summary as Doc,
} from '../state/store.ts';
import { bytes, count, n } from './format.ts';
import { Icon } from './Icon.tsx';
import { Refusal } from './Refusal.tsx';
import '../styles/files.css';

// On a phone, ask before reading a file bigger than this.
const ASK_ABOVE = 50_000_000;

function read(source: Source): void {
  const { blob, name } = source;
  reading();
  const extra: Parameters<typeof data.open>[4] = {};
  if (source.parts) extra.parts = source.parts;
  // For the benchmarks: ?parse=whole reads GeoJSON with one JSON.parse.
  if (new URLSearchParams(location.search).get('parse') === 'whole') extra.whole = true;
  const { id, done } = data.open(
    blob,
    name,
    options.peek(),
    (p) => {
      const l = loading.peek();
      if (l?.id === id)
        loading.value = { ...l, done: p.done, total: p.total, features: p.features };
    },
    extra,
  );
  batch(() => {
    loadError.value = null;
    loading.value = { id, name, done: 0, total: blob.size, features: 0, cancelling: false };
  });
  void done.then((result) => {
    batch(() => {
      seen(result);
      if (loading.peek()?.id === id) loading.value = null;
      if (!result.ok) {
        if (!result.cancelled) loadError.value = { name, problem: result.problem };
        return;
      }
      // A file that finished before its cancel arrived is the document
      // anyway: the worker has it.
      wasRead(result, source.after);
    });
  });
}

/** Opens a file, or text too long or too foreign for a box. */
export function open(source: Source): void {
  if (source.blob.size > ASK_ABOVE && matchMedia('(pointer: coarse)').matches) {
    cancelLoad();
    asking.value = source;
    return;
  }
  read(source);
}

/** The answer to `asking`. */
function answer(yes: boolean): void {
  const source = asking.peek();
  asking.value = null;
  if (source && yes) read(source);
}

/** Opens what a file picker or a drop gave. One document at a time. */
export function openFiles(files: File[]): void {
  const [first] = files;
  if (!first) return;
  // The files of a Shapefile dropped together are one document.
  const shp = files.find((f) => /\.shp$/i.test(f.name));
  if (shp) {
    const stem = shp.name.slice(0, -4).toLowerCase();
    const parts: Record<string, Blob> = {};
    for (const f of files) {
      const m = /^(.*)\.(dbf|prj|cpg)$/i.exec(f.name);
      if (m?.[1]?.toLowerCase() === stem && m[2]) parts[m[2].toLowerCase()] = f;
    }
    open({ blob: shp, name: shp.name, parts });
    return;
  }
  const source: Source = { blob: first, name: first.name };
  if (files.length > 1) {
    source.after = `This is ${first.name}, the first of the ${files.length} files. The playground holds one document at a time.`;
  }
  open(source);
}

/**
 * The summary while a file waits for a yes or is being read. Null when
 * neither is the case, and the panel shows the document's own.
 */
export function Reading(): JSX.Element | null {
  const a = asking.value;
  const l = loading.value;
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
  if (!l) return null;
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

const degrees = (v: number): string => v.toFixed(5);

/** What a file held, once it is open. */
export function Facts({ d }: { d: Doc }): JSX.Element {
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

/** Why a file didn't open. The document that was there is still there. */
export function LoadError(): JSX.Element | null {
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

/** What the page shows while a file is dragged over it. */
export function DropCard(): JSX.Element {
  return (
    <div class="drop" role="status">
      <div class="drop__box">
        <Icon name="file" size={32} />
        <p class="drop__title">Drop it to open it</p>
        <p class="drop__sub">
          GeoJSON, geotini strings, WKT, WKB, KML, GPX, TopoJSON, CSV, FlatGeobuf or a zipped
          Shapefile. The file stays in your browser.
        </p>
      </div>
    </div>
  );
}
