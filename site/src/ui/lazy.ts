// The geotini panel's tools are a chunk of their own: the options, the
// list of strings, the sizes, the canonical notice and the binary view.
// The first screen is a text box and needs none of them, so they are asked
// for when the page first has nothing to do, or with the first document.

import { signal } from '@preact/signals';

type Tools = typeof import('./Tools.tsx');

/** The tools, once they are here. */
export const tools = signal<Tools | null>(null);

let asked = false;

export function loadTools(): void {
  if (asked) return;
  asked = true;
  import('./Tools.tsx').then(
    (m) => (tools.value = m),
    () => {
      // Offline, or a deploy replaced the file. The next document asks again.
      asked = false;
    },
  );
}
