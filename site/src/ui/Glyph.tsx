// The icons of the drawing tools and the table: the same kind as Icon.tsx
// has (a 24 px grid, a 1.75 px round stroke), in a file of their own so
// that the first screen doesn't carry them. Most are Lucide's (ISC). The
// point, the line, the hole and the two for taking a position out are drawn
// here, since Lucide has no icon that says a vertex.

import type { JSX } from 'preact';

const glyphs = {
  edit: (
    <path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z" />
  ),
  point: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
    </>
  ),
  line: (
    <>
      <circle cx="4.5" cy="18.5" r="2" />
      <circle cx="19.5" cy="5.5" r="2" />
      <path d="m5.8 16.9 3.7-6.4 5 3 3.7-6.4" />
    </>
  ),
  polygon: (
    <path d="M10.83 2.38a2 2 0 0 1 2.34 0l8 5.74a2 2 0 0 1 .73 2.25l-3.04 9.26a2 2 0 0 1-1.9 1.37H7.04a2 2 0 0 1-1.9-1.37L2.1 10.37a2 2 0 0 1 .73-2.25z" />
  ),
  rectangle: <rect width="18" height="14" x="3" y="5" rx="2" />,
  circle: <circle cx="12" cy="12" r="9.5" />,
  hole: (
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <circle cx="12" cy="12" r="3.5" />
    </>
  ),
  unpoint: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M8 12h8" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </>
  ),
  redo: (
    <>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2M10 11v6M14 11v6" />
    </>
  ),
  plus: <path d="M5 12h14M12 5v14" />,
  columns: (
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18M15 3v18" />
    </>
  ),
  wide: <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />,
  narrow: <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />,
  up: <path d="m5 12 7-7 7 7M12 19V5" />,
  down: <path d="M12 5v14M19 12l-7 7-7-7" />,
} satisfies Record<string, JSX.Element>;

export type GlyphName = keyof typeof glyphs;

export function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }): JSX.Element {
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
      {glyphs[name]}
    </svg>
  );
}
