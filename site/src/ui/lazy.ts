// The parts of the page that are chunks of their own. The first screen is a
// text box and needs none of them:
//
//   tools     the geotini tab's list, options, sizes and binary view, asked
//             for when the page first has nothing to do, or with the first
//             document
//   editor    the GeoJSON tab's editor, CodeMirror, with that tab
//   table     the table of features, with its tab
//   mapTools  the drawing tools' buttons, once the map is there. What draws
//             is another chunk again, asked for by the first tool picked.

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
export const [editor, loadEditor] = lazy(() => import('./Editor.tsx'));
export const [table, loadTable] = lazy(() => import('./Table.tsx'));
export const [mapTools, loadMapTools] = lazy(() => import('./MapTools.tsx'));
