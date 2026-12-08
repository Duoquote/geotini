// The document in the address bar. A link's fragment names the strings of
// a document (share/link.ts), and this opens it: through the same path a
// pasted text takes, so it is one step of undo like any other. From then on
// the address follows the document, so that a reload has it again and the
// address bar is a link to it.
//
// A chunk of its own: it comes with the first document, or at once when
// the page was opened with a fragment.

import { effect } from '@preact/signals';
import * as data from '../data/client.ts';
import { LINK_LIMIT, baseOf, fragmentOf, linkLength, parseLink } from '../share/link.ts';
import { doc, loadError, replaceWith, type Summary } from './store.ts';
import { embedded } from './ui.ts';

/** The page's address without a fragment: what a link starts with. */
export const base = baseOf(location);

// The fragment this page wrote last. Seeing it again isn't a link to open.
let written: string | null = null;

/** Opens the document the address names, if it names one. */
function restore(): void {
  if (location.hash === written) return;
  const link = parseLink(location.hash);
  if (!link) return;
  if (link.error !== undefined) {
    // The document that is there stays, as after a file that didn't open.
    loadError.value = { name: 'The link', problem: { message: link.error } };
    return;
  }
  if (link.strings.length > 0) replaceWith(link.strings.join('\n'));
}

/**
 * The strings of the document, for a link. Null while they are still being
 * counted, and when a link of them would be longer than LINK_LIMIT.
 */
export async function linkStrings(d: Summary): Promise<string[] | null> {
  const s = d.sizes;
  if (!s || linkLength(base.length, s.chars, d.features - s.skipped) > LINK_LIMIT) return null;
  const text = await data.text('geotini', 0, d.features);
  // A feature without a string is an empty line, and isn't in a link.
  return text.split('\n').filter((line) => line !== '');
}

function write(fragment: string): void {
  const hash = fragment === '' ? '' : `#${fragment}`;
  if (location.hash !== hash) {
    try {
      // The same entry of the history: Back still leaves the playground.
      history.replaceState(history.state, '', hash || location.pathname + location.search);
    } catch {
      // Safari takes 100 of these in 30 seconds and then throws. The next
      // change of the document writes the address again.
      return;
    }
  }
  written = location.hash;
}

// What the address was last written for, and whether there was a document.
let last = '';
let had = false;
let timer = 0;

// An embedded page shows what its address says and doesn't change it.
if (!embedded) {
  effect(() => {
    const d = doc.value;
    if (!d) {
      clearTimeout(timer);
      last = '';
      // Not before there was a document: a link that didn't open stays in
      // the address bar, to be looked at.
      if (had) write('');
      had = false;
      return;
    }
    had = true;
    const key = `${d.revision} ${d.stamp}`;
    if (!d.sizes || key === last) return;
    last = key;
    clearTimeout(timer);
    // Not on every key: when the document has been still for a moment.
    timer = window.setTimeout(() => {
      void linkStrings(d).then((strings) => {
        const now = doc.peek();
        if (now?.revision === d.revision && now.stamp === d.stamp) {
          // A document too long for a link leaves no fragment, and not
          // the one of the document before it.
          write(fragmentOf(strings ?? []));
        }
      });
    }, 400);
  });
}

// Someone put another link into the address bar of the open page.
addEventListener('hashchange', restore);
restore();
