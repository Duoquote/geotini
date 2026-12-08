// The parts of the page that are chunks of their own. The first screen is a
// text box and needs none of them:
//
//   tools     the geotini tab's list, options, sizes and binary view, asked
//             for when the page first has nothing to do, or with the first
//             document
//   whole     the choice between one string for a whole document and one
//             per feature, and the notes under the one string, with the
//             first document of several features
//   editor    the GeoJSON tab's editor, CodeMirror, with that tab
//   table     the table of features, with its tab
//   mapTools  the drawing tools' buttons, once the map is there. What draws
//             is another chunk again, asked for by the first tool picked.
//   share     the dialog of the Share button: links, the QR code, files,
//             the embed and the code, when the button is first pressed
//   url       the document in the address bar, with the first document or
//             at once when the page was opened with a link
//   embed     the strip under the map of an embedded page
//   files     what opens a file and shows it being read, with the first
//             file, a drag over the page or the press on Open

import { signal, type Signal } from '@preact/signals';

function lazy<T>(load: () => Promise<T>): [Signal<T | null>, () => void] {
  const module = signal<T | null>(null);
  let asked = false;
  return [
    module,
    () => {
      if (asked) return;
      asked = true;
      load().then(
        (m) => (module.value = m),
        () => {
          // Offline, or a deploy replaced the file. The next use asks again.
          asked = false;
        },
      );
    },
  ];
}

export const [tools, loadTools] = lazy(() => import('./Tools.tsx'));
export const [whole, loadWhole] = lazy(() => import('./Whole.tsx'));
export const [editor, loadEditor] = lazy(() => import('./Editor.tsx'));
export const [table, loadTable] = lazy(() => import('./Table.tsx'));
export const [mapTools, loadMapTools] = lazy(() => import('./MapTools.tsx'));
export const [share, loadShare] = lazy(() => import('./Share.tsx'));
export const [, loadUrl] = lazy(() => import('../state/url.ts'));
export const [embed, loadEmbed] = lazy(() => import('./Embed.tsx'));

/** What opens files. A promise, since a file waits for it. */
export const files = signal<typeof import('./Files.tsx') | null>(null);
export const loadFiles = (): Promise<typeof import('./Files.tsx')> =>
  import('./Files.tsx').then((m) => (files.value = m));

/** The same, asked for ahead of a file: a failure shows when one is opened. */
export const wantFiles = (): void => void loadFiles().catch(() => undefined);
