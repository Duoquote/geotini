// The dialog of the Share button: a link to the document with its QR code,
// the document as a file, an embed of it, and code that reads its string in
// each language. A chunk of its own (ui/lazy.ts), asked for when the button
// is first pressed.

import { signal, useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import * as data from '../data/client.ts';
import { settingsText } from '../data/options.ts';
import type { ExportFormat, Exported, Inspection, Row, Whole } from '../data/types.ts';
import {
  LINK_LIMIT,
  QR_BYTES,
  SHORT_LINK,
  fragmentOf,
  linkLength,
  type LinkTheme,
} from '../share/link.ts';
import { QUIET, qr, qrPath, qrSvg, type Qr } from '../share/qr.ts';
import { snippets, type SnippetInput } from '../share/snippets.ts';
import { doc, mode, one, options, selected, type Summary } from '../state/store.ts';
import { sharing } from '../state/ui.ts';
import { base, linkStrings } from '../state/url.ts';
import '../styles/share.css';
import { Copy } from './Copy.tsx';
import { bytes, count, n } from './format.ts';
import { Icon } from './Icon.tsx';
import { whole } from './lazy.ts';

const TABS = [
  { id: 'link', label: 'Link' },
  { id: 'file', label: 'Download' },
  { id: 'embed', label: 'Embed' },
  { id: 'code', label: 'Code' },
] as const;

type TabId = (typeof TABS)[number]['id'];

// Which tab is open, and what was picked in each. Here and not in the
// components, so the dialog opens the way it was left.
const open = signal<TabId>('link');
const indent = signal(true);
const rounded = signal(false);
const embedTheme = signal<LinkTheme | ''>('');
const language = signal('js');

/** An icon that only this chunk has: the first screen doesn't carry it. */
function Mark({ d, size = 16 }: { d: string; size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

// Lucide's download and external-link (ISC).
const DOWN = 'M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5';
const OUT = 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6';

/** Hands a file to the browser's downloads. */
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // The download has the Blob by now. A minute is for a browser that asks first.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A file's name without its extension: the opened file's, or what the document is. */
function stemOf(d: Summary): string {
  const stem = (d.name ?? '').replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '-');
  return stem || (d.features === 1 ? 'geometry' : 'geometries');
}

// The link.

type Linked =
  /** The strings are still being counted, or asked for. */
  | { state: 'wait' }
  /** More strings than a link takes: how long it would be. */
  | { state: 'long'; length: number }
  /** `one` when the link is the document's one string, and not a string per feature. */
  | { state: 'ready'; strings: string[]; url: string; one: One | null };

type One = Whole & { ok: true };

/**
 * The link follows the way the geotini tab shows the document: its one
 * string, or a string per feature. A document that has no single string
 * has the strings of its features in its link.
 */
function useLink(d: Summary): Linked {
  const found = useSignal<{ key: string; strings: string[] | null } | null>(null);
  const w = one.value;
  const single = w?.ok ? w : null;
  const counted = single !== null || (d.sizes !== null && (w !== null || mode.value === 'each'));
  const key = `${d.revision} ${d.stamp} ${counted} ${single !== null}`;
  useEffect(() => {
    if (!counted || single) return;
    let stale = false;
    void linkStrings(d).then((strings) => {
      if (!stale) found.value = { key, strings };
    });
    return () => {
      stale = true;
    };
  }, [key]);
  if (single) {
    const length = linkLength(base.length, single.chars, 1);
    if (length > LINK_LIMIT) return { state: 'long', length };
    const strings = [single.text];
    return { state: 'ready', strings, url: `${base}#${fragmentOf(strings)}`, one: single };
  }
  const s = d.sizes;
  const f = found.value;
  if (!s || f?.key !== key) return { state: 'wait' };
  if (!f.strings) {
    return { state: 'long', length: linkLength(base.length, s.chars, d.features - s.skipped) };
  }
  return { state: 'ready', strings: f.strings, url: `${base}#${fragmentOf(f.strings)}`, one: null };
}

/** What a link doesn't hold. Said every time, since nothing in a link shows it. */
function OnlyGeometry(props: { d: Summary; of: string; one: One | null }): JSX.Element {
  const { d, of, one } = props;
  const without = one ? d.features - one.members : d.sizes ? d.sizes.skipped : 0;
  return (
    <p class="share__hint" data-share="geometry-only">
      {of} holds the geometry and nothing else, with the numbers the{' '}
      {one || d.features === 1 ? 'string holds' : 'strings hold'}. Properties and ids aren't in it:
      to keep them, download GeoJSON.
      {without > 0 &&
        ` ${count(without, 'feature has', 'features have')} no ${one ? 'geometry' : 'string'} and ${without === 1 ? "isn't" : "aren't"} in it either.`}
    </p>
  );
}

function TooLong({ length, what }: { length: number; what: string }): JSX.Element {
  return (
    <div class="message message--stack" role="status" data-share="too-long">
      <Icon name="info" />
      <div class="message__text">
        <p>
          <strong class="message__title">This document is too long for {what}.</strong> Its link
          would be {n(length)} characters, and the playground stops at {n(LINK_LIMIT)}. A browser
          opens a longer one, but Windows starts no program with more than 32,767 characters, so a
          longer link can't be opened there from a chat or a mail.
        </p>
        <p>Send it as a file instead. Whoever gets it drops it on the playground.</p>
        <p class="share__actions">
          <button
            class="text-button text-button--go"
            type="button"
            onClick={() => (open.value = 'file')}
          >
            <Mark d={DOWN} size={14} />
            Download a file
          </button>
        </p>
      </div>
    </div>
  );
}

function Waiting(): JSX.Element {
  return (
    <p class="share__hint" role="status">
      Counting the strings.
    </p>
  );
}

function NoGeometry(): JSX.Element {
  return (
    <p class="message" role="status">
      <Icon name="info" />
      <span class="message__text">
        Nothing in this document has a geotini string, so there is nothing to put in a link.
      </span>
    </p>
  );
}

/** A code as a PNG, at least 1,024 pixels a side. */
function png(code: Qr): Promise<Blob | null> {
  const side = code.size + QUIET * 2;
  const scale = Math.max(4, Math.ceil(1024 / side));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  // Dark on white whatever the theme: it is what a reader expects.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (code.modules[y * code.size + x]) {
        ctx.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
      }
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function QrCode({ url, stem }: { url: string; stem: string }): JSX.Element {
  // A link is ASCII, so its characters are its bytes.
  const code = url.length <= QR_BYTES ? qr(url) : null;
  if (!code) {
    return (
      <p class="share__hint" data-share="no-qr">
        No QR code: one holds {n(QR_BYTES)} characters at most, and this link has {n(url.length)}.
      </p>
    );
  }
  const side = code.size + QUIET * 2;
  return (
    <figure class="qr">
      <svg
        class="qr__code"
        viewBox={`0 0 ${side} ${side}`}
        // Three pixels to a module where there is room, so that a big code
        // is drawn big enough for a camera.
        style={{ width: `${Math.max(176, side * 3)}px` }}
        shape-rendering="crispEdges"
        role="img"
        aria-label="QR code of the link"
        data-modules={code.size}
        data-version={code.version}
        data-level={code.level}
      >
        <path class="qr__paper" d={`M0 0h${side}v${side}H0z`} />
        <path class="qr__ink" d={qrPath(code)} />
      </svg>
      <figcaption class="qr__about">
        <p class="share__hint">
          The link as a QR code, {code.size} modules a side.
          {code.size > 101 && ' A code this dense wants a good camera, held close.'}
        </p>
        <p class="share__actions">
          <button
            class="text-button"
            type="button"
            onClick={() =>
              void png(code).then((blob) => {
                if (blob) save(blob, `${stem}-qr.png`);
              })
            }
          >
            <Mark d={DOWN} size={14} />
            PNG
          </button>
          <button
            class="text-button"
            type="button"
            onClick={() =>
              save(new Blob([qrSvg(code)], { type: 'image/svg+xml' }), `${stem}-qr.svg`)
            }
          >
            <Mark d={DOWN} size={14} />
            SVG
          </button>
        </p>
      </figcaption>
    </figure>
  );
}

function LinkTab({ d, link }: { d: Summary; link: Linked }): JSX.Element {
  const box = useRef<HTMLTextAreaElement>(null);
  const failed = useSignal(false);
  if (link.state === 'wait') return <Waiting />;
  if (link.state === 'long') return <TooLong length={link.length} what="a link" />;
  if (link.strings.length === 0) return <NoGeometry />;
  const { url } = link;
  const Whole = whole.value;
  const send = async (): Promise<void> => {
    try {
      await navigator.share({ title: 'A geometry in the geotini playground', url });
      failed.value = false;
    } catch (e) {
      // Closing the sheet without picking anything is not a failure.
      failed.value = !(e instanceof DOMException && e.name === 'AbortError');
    }
  };
  return (
    <>
      <div class="share__field">
        <div class="field__head">
          <label class="field__label" for="share-link">
            Link to this document, {count(url.length, 'character')}
          </label>
          <div class="field__actions">
            {/* Phones have a sheet of apps to send a link with. */}
            {'share' in navigator && (
              <button
                class="text-button"
                type="button"
                data-share="send"
                onClick={() => void send()}
              >
                <Icon name="share" size={14} />
                Send
              </button>
            )}
            <Copy text={url} label="the link" fallback={() => box.current?.select()} />
          </div>
        </div>
        <textarea
          ref={box}
          id="share-link"
          class="field__input share__text"
          readOnly
          rows={3}
          spellcheck={false}
          value={url}
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>
      {failed.value && (
        <p class="message message--error" role="alert">
          <Icon name="alert" />
          <span class="message__text">The link couldn't be handed over. Copy it instead.</span>
        </p>
      )}
      {/* What says that the features are one geometry in this link is with
          the rest about the one string, which the panel has loaded. */}
      {link.one && d.features > 1 && Whole && (
        <Whole.Linked type={link.one.type} members={link.one.members} />
      )}
      {url.length > SHORT_LINK && (
        <p class="message" role="status" data-share="long-link">
          <Icon name="info" />
          <span class="message__text">
            A long link. Discord takes {n(SHORT_LINK)} characters in a message and Telegram 4,096. A
            file is the safer way.
          </span>
        </p>
      )}
      <QrCode url={url} stem={stemOf(d)} />
      <OnlyGeometry d={d} of="A link" one={link.one} />
    </>
  );
}

// Files.

interface Kind {
  id: ExportFormat;
  label: string;
  what: string;
  /** The file's name for a stem, and what a picker of files calls its kind. */
  name: (stem: string) => string;
  mime: string;
}

const KINDS: Kind[] = [
  { id: 'geojson', label: 'GeoJSON', what: 'A FeatureCollection, with the properties', name: (s) => `${s}.geojson`, mime: 'application/geo+json' }, // prettier-ignore
  { id: 'geotini', label: 'geotini strings', what: 'One string to a line', name: (s) => `${s}.geotini`, mime: 'text/plain' }, // prettier-ignore
  { id: 'csv', label: 'CSV', what: 'A geotini column, an id column if features have ids, then a column for each property', name: (s) => `${s}.csv`, mime: 'text/csv' }, // prettier-ignore
  { id: 'ndjson', label: 'NDJSON', what: 'GeoJSON, one feature to a line', name: (s) => `${s}.ndjson`, mime: 'application/x-ndjson' }, // prettier-ignore
  { id: 'values', label: 'Binary values', what: 'As hex, one value to a line', name: (s) => `${s}-values.txt`, mime: 'text/plain' }, // prettier-ignore
  { id: 'wkt', label: 'WKT', what: 'One geometry to a line', name: (s) => `${s}.wkt`, mime: 'text/plain' }, // prettier-ignore
  { id: 'kml', label: 'KML', what: 'A placemark for each feature', name: (s) => `${s}.kml`, mime: 'application/vnd.google-earth.kml+xml' }, // prettier-ignore
  { id: 'gpx', label: 'GPX', what: 'Waypoints and tracks: points and lines only', name: (s) => `${s}.gpx`, mime: 'application/gpx+xml' }, // prettier-ignore
];

// A document of more positions than this is written straight into a file
// the user picks, where the browser can do that, and never into memory. A
// smaller one is a plain download, which asks nothing.
//
// A download holds the file while it is written and for the minute after:
// measured with scripts/blob.mjs, the browser had 123 MB more for a 169 MB
// file (2.2 million positions) and kept 267 MB more afterwards than with
// the picker, and for 17 MB and 51 MB (0.2 and 0.7 million) the two were
// within the noise of each other, a few tens of MB. Both take the same
// time. So the question is asked from a million positions on, where the
// file is about 75 MB of GeoJSON. DESIGN.md has the table.
//
// `?pick=0` in the address asks for every document: the tests and the
// benchmarks write small files through the picker's path with it.
const PICK_ABOVE = Number(new URLSearchParams(location.search).get('pick') ?? 1_000_000);

type Picker = (options: object) => Promise<FileSystemFileHandle>;

interface Writing {
  name: string;
  /** How far it is, 0 to 1, and how many features are written. */
  share: number;
  written: number;
}

type Outcome =
  | { ok: true; name: string; bytes: number; written: number; notes: string[]; picked: boolean }
  | { ok: false; name: string; message: string };

// What is being written, and what became of the last file.
const writing = signal<Writing | null>(null);
const outcome = signal<Outcome | null>(null);

async function download(d: Summary, kind: Kind): Promise<void> {
  if (writing.peek()) return;
  const name = kind.name(stemOf(d));
  const request: { t: 'export'; format: ExportFormat; pretty?: true; rounded?: true; handle?: FileSystemFileHandle } = { t: 'export', format: kind.id }; // prettier-ignore
  if (indent.peek()) request.pretty = true;
  if (rounded.peek()) request.rounded = true;
  const picker = (window as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (picker && d.positions > PICK_ABOVE) {
    try {
      const extension = name.slice(name.lastIndexOf('.'));
      request.handle = await picker({
        suggestedName: name,
        types: [{ description: kind.label, accept: { [kind.mime]: [extension] } }],
      });
    } catch (e) {
      // The user closed the picker: no file.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      // No picker in this frame or under this policy: a download instead.
    }
  }
  outcome.value = null;
  writing.value = { name, share: 0, written: 0 };
  const result = await data.send<Exported | null>(request, (p) => {
    writing.value = { name, share: p.total > 0 ? p.done / p.total : 0, written: p.features };
  });
  writing.value = null;
  if (!result) {
    outcome.value = { ok: false, name, message: "The page's worker stopped. Reload the page." };
  } else if (result.ok) {
    if (result.blob) save(result.blob, name);
    outcome.value = { ...result, name, picked: result.blob === null };
  } else if (!result.cancelled) {
    outcome.value = { ok: false, name, message: result.message };
  }
}

function FileTab({ d }: { d: Summary }): JSX.Element {
  const w = writing.value;
  const o = outcome.value;
  const settings = `${settingsText(options.value)}, the ${options.value.encoder} encoder`;
  return (
    <>
      <ul class="kinds" aria-label="Formats">
        {KINDS.map((kind) => (
          <li key={kind.id}>
            <button
              class="kind"
              type="button"
              disabled={w !== null}
              data-format={kind.id}
              onClick={() => void download(d, kind)}
            >
              <span class="kind__label">{kind.label}</span>
              <span class="kind__what">{kind.what}</span>
              <Mark d={DOWN} />
            </button>
          </li>
        ))}
      </ul>
      {w && (
        <div class="share__progress" data-share="writing">
          <p class="share__status" role="status">
            Writing {w.name}: {Math.round(w.share * 100)}%
          </p>
          <button
            class="text-button"
            type="button"
            onClick={() => void data.send({ t: 'export', stop: true })}
          >
            Stop
          </button>
          <div
            class="share__bar"
            role="progressbar"
            aria-label={`Writing ${w.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(w.share * 100)}
          >
            <div style={{ transform: `scaleX(${w.share})` }} />
          </div>
        </div>
      )}
      {o &&
        !w &&
        (o.ok ? (
          <div class="message message--stack" role="status" data-share="written">
            <Icon name="check" />
            <div class="message__text">
              <p>
                {o.name} {o.picked ? 'is written' : 'is in your downloads'}:{' '}
                {count(o.written, 'feature')}, {bytes(o.bytes)}.
              </p>
              {o.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          </div>
        ) : (
          <p class="message message--error" role="alert" data-share="not-written">
            <Icon name="alert" />
            <span class="message__text">{o.message}</span>
          </p>
        ))}
      <div class="share__ticks">
        <label class="share__tick">
          <input
            type="checkbox"
            checked={indent.value}
            onChange={(e) => (indent.value = e.currentTarget.checked)}
          />
          <span>Indent the GeoJSON, as its tab does. Without it, a feature is one line.</span>
        </label>
        <label class="share__tick">
          <input
            type="checkbox"
            checked={rounded.value}
            onChange={(e) => (rounded.value = e.currentTarget.checked)}
          />
          <span>
            Coordinates as the strings hold them, and not as the document has them. It's for
            GeoJSON, NDJSON, WKT, KML and GPX.
          </span>
        </label>
      </div>
      <p class="share__hint">
        {d.given
          ? 'The strings are written as they were given.'
          : `The strings are written at the options: ${settings}.`}{' '}
        The playground opens each of these files again.
      </p>
    </>
  );
}

// The embed.

function EmbedTab({ d, link }: { d: Summary; link: Linked }): JSX.Element {
  const box = useRef<HTMLTextAreaElement>(null);
  if (link.state === 'wait') return <Waiting />;
  if (link.state === 'long') return <TooLong length={link.length} what="an embed" />;
  if (link.strings.length === 0) return <NoGeometry />;
  const theme = embedTheme.value;
  const src = `${base}#${fragmentOf(link.strings, { embed: true, theme: theme || null })}`;
  const html = `<iframe src="${src}" width="100%" height="400" style="border: 0" loading="lazy" title="A map of a geotini geometry" allow="clipboard-write"></iframe>`;
  return (
    <>
      <p class="share__hint">
        A frame for a page of your own: the map with the geometry on it, and the string under it.
        Nothing in it can be edited.
      </p>
      <div class="share__row">
        <label class="share__label" for="embed-theme">
          Theme
        </label>
        <span class="share__select">
          <select
            id="embed-theme"
            value={theme}
            onChange={(e) => (embedTheme.value = e.currentTarget.value as LinkTheme | '')}
          >
            <option value="">The reader's own</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </span>
        <a class="text-button" href={src} target="_blank" rel="noopener" data-share="embed-open">
          <Mark d={OUT} size={14} />
          Try it
        </a>
      </div>
      <div class="share__field">
        <div class="field__head">
          <label class="field__label" for="share-embed">
            HTML
          </label>
          <div class="field__actions">
            <Copy text={html} label="the HTML" fallback={() => box.current?.select()} />
          </div>
        </div>
        <textarea
          ref={box}
          id="share-embed"
          class="field__input share__text"
          readOnly
          rows={5}
          spellcheck={false}
          value={html}
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>
      <OnlyGeometry d={d} of="An embed" one={link.one} />
    </>
  );
}

// The code.

function Block(props: {
  label: string;
  text: string;
  /** All of it, when `text` is only what is shown. */
  full?: () => Promise<string | null>;
}): JSX.Element {
  return (
    <div class="share__field">
      <div class="field__head">
        <p class="field__label">{props.label}</p>
        <div class="field__actions">
          <Copy text={props.full ?? props.text} label={`the ${props.label.toLowerCase()}`} />
        </div>
      </div>
      {/* A line too long for the box goes on under itself, four characters
          in from where it began, so code reads as code on a phone too. Each
          line is a box with its own line break at its end: the text in the
          page is the text exactly, and so is a selection of it that is
          copied. */}
      <pre class="share__code" tabIndex={0}>
        <code>
          {props.text.split('\n').map((line, i, all) => {
            // A tab is two characters wide here (tab-size).
            const hang = /^\s*/.exec(line)?.[0].replaceAll('\t', '  ').length ?? 0;
            return (
              <span
                class="share__line"
                style={{ paddingLeft: `${hang + 4}ch`, textIndent: `-${hang + 4}ch` }}
              >
                {/* Two things stay in one piece. The indent with the first
                    character after it: a long string at the start of a line
                    otherwise went to the next row and left this one empty.
                    And a short word with a hyphen in it, which a browser
                    may break after: `--libs` is no good as `--` and `libs`.
                    A long one, the string itself, may break anywhere. */}
                {line
                  .split(/(^\s*\S|\S*-\S*)/)
                  .map((part, j) =>
                    j % 2 && part.length < 25 ? <span class="share__word">{part}</span> : part,
                  )}
                {i < all.length - 1 && '\n'}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}

// A string longer than this is shown by its start. Copy takes all of it.
const SHOWN = 240;

function CodeTab({ d }: { d: Summary }): JSX.Element {
  // The document as one string, when it is shown that way and has one: the
  // code is for that string then, and it has no row.
  const w = one.value;
  const single = w?.ok ? w : null;
  const row = single ? -1 : (selected.value ?? 0);
  type Of = Pick<Row, 'type' | 'positions'>;
  const seen = useSignal<{ stamp: number; row: Of | null; forms: Inspection | null } | null>(null);
  useEffect(() => {
    let stale = false;
    void Promise.all([
      single ? [{ type: single.type, positions: d.positions }] : data.rows(row, row + 1),
      single ? data.one<Inspection | null>('inspect') : data.inspect(row),
    ]).then(([rows, forms]) => {
      if (!stale) seen.value = { stamp: d.stamp, row: rows[0] ?? null, forms };
    });
    return () => {
      stale = true;
    };
  }, [row, d.stamp, d.revision]);
  const s = seen.value;
  // Also while the one string is still being written.
  if (s?.stamp !== d.stamp || (s.forms && s.forms.row !== row) || (!w && mode.value === 'whole')) {
    return <Waiting />;
  }
  const { forms } = s;
  if (!forms || !s.row?.type) {
    return (
      <p class="message" role="status">
        <Icon name="info" />
        <span class="message__text">
          {row >= 0 && d.features > 1
            ? `Feature ${n(row + 1)} has no string`
            : 'There is no string'}
          , so there is nothing to decode.
        </span>
      </p>
    );
  }
  const input = (string: string, encoded: string | null): SnippetInput => ({
    string,
    encoded,
    options: options.value,
    type: s.row?.type ?? 'Point',
    positions: s.row?.positions ?? 0,
  });
  // What the encoder writes at the options: another string when this one
  // was given at settings of its own, and nothing when it refuses.
  const encoded = forms.atOptionsRefused !== undefined ? null : (forms.atOptions ?? forms.string);
  const cut = forms.chars > SHOWN;
  const shown = snippets(input(cut ? `${forms.string.slice(0, 40)}...` : forms.string, encoded));
  const at = Math.max(
    0,
    shown.findIndex((x) => x.id === language.value),
  );
  const snippet = shown[at];
  if (!snippet) return <Waiting />;
  // The snippet with the whole string in it, asked of the worker when it is copied.
  const full = async (): Promise<string | null> => {
    const string = await (single ? data.one('string') : data.form(row, 'string'));
    return string === null ? null : (snippets(input(string, encoded))[at]?.code ?? null);
  };
  return (
    <>
      <ul class="examples__list" aria-label="Language">
        {shown.map((x) => (
          <li key={x.id}>
            <button
              class="chip"
              type="button"
              aria-pressed={x.id === snippet.id}
              onClick={() => (language.value = x.id)}
            >
              {x.label}
            </button>
          </li>
        ))}
      </ul>
      <Block label="Install" text={snippet.install} />
      {cut ? (
        <Block label="Code" text={snippet.code} full={full} />
      ) : (
        <Block label="Code" text={snippet.code} />
      )}
      <p class="share__hint">
        {single
          ? d.features > 1 && 'This is the whole document as one string. '
          : d.features > 1 && `This is feature ${n(row + 1)} of ${n(d.features)}. `}
        {!single &&
          d.features > 1 &&
          selected.value === null &&
          'Select another in the list or on the map to have its code. '}
        {cut &&
          `The string has ${n(forms.chars)} characters, so the code shows its start. Copy takes all of it. `}
        It decodes the string, then encodes the geometry again at the options.{' '}
        <a href={snippet.docs} target="_blank" rel="noopener">
          The README for {snippet.label}
        </a>{' '}
        has the rest.
      </p>
    </>
  );
}

export function Share(): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = sharing.value;
  const d = doc.value;
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (shown && !el.open) el.showModal();
    else if (!shown && el.open) el.close();
  }, [shown]);
  // The document went away under the dialog: an undo, from the keyboard.
  useEffect(() => {
    if (!d) sharing.value = false;
  }, [d === null]);
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const at = TABS.findIndex((t) => t.id === open.value) + (e.key === 'ArrowLeft' ? 3 : 1);
    const next = TABS[at % 4]?.id ?? 'link';
    open.value = next;
    document.getElementById(`share-tab-${next}`)?.focus();
    e.preventDefault();
  };
  return (
    <dialog
      ref={dialog}
      class="share"
      aria-labelledby="share-title"
      onClose={() => (sharing.value = false)}
      // A press outside the box, on the backdrop, closes it.
      onClick={(e) => {
        if (e.target === e.currentTarget) sharing.value = false;
      }}
    >
      {shown && d && (
        <div class="share__box">
          <header class="share__head">
            <h2 class="share__title" id="share-title">
              Share
            </h2>
            <button
              class="icon-button"
              type="button"
              aria-label="Close"
              onClick={() => (sharing.value = false)}
            >
              <Icon name="close" size={18} />
            </button>
          </header>
          <div class="tabs" role="tablist" aria-label="Ways to share" onKeyDown={onKey}>
            {TABS.map((t) => (
              <button
                key={t.id}
                id={`share-tab-${t.id}`}
                class="tab"
                type="button"
                role="tab"
                aria-selected={open.value === t.id}
                aria-controls="share-panel"
                tabIndex={open.value === t.id ? 0 : -1}
                onClick={() => (open.value = t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Body d={d} />
        </div>
      )}
    </dialog>
  );
}

function Body({ d }: { d: Summary }): JSX.Element {
  const link = useLink(d);
  const tab = open.value;
  return (
    <div
      class="share__body"
      id="share-panel"
      role="tabpanel"
      aria-labelledby={`share-tab-${tab}`}
      data-tab={tab}
    >
      {tab === 'link' && <LinkTab d={d} link={link} />}
      {tab === 'file' && <FileTab d={d} />}
      {tab === 'embed' && <EmbedTab d={d} link={link} />}
      {tab === 'code' && <CodeTab d={d} />}
    </div>
  );
}
