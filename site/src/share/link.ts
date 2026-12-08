// A document in a link. Its geotini strings are the fragment of the URL,
// so no server ever sees them:
//
//   #g=U6-EgwypdYOSOLEubRTJXU          one geometry
//   #g=U6-EgwypdYOSOLEubRTJXU.DZqSC6hPP   several, with a dot between them
//
// A string's alphabet is A-Z, a-z, 0-9, - and _, so a dot can't be part of
// one, and it needs no escaping in a fragment. The precision of each string
// is in the string. After the strings, with & between:
//
//   embed=1               the map and the string, without the panel
//   theme=light or dark   for this visit, whatever is stored or the system says
//
// DESIGN.md, "Links", has the numbers behind the three lengths below.

export const SEPARATOR = '.';

/** A link up to this long fits a message in every chat app we know the limit of. */
export const SHORT_LINK = 2000;

/** The most bytes a QR code holds: version 40 at level L. */
export const QR_BYTES = 2953;

/** The longest link the playground writes. Above it a file is the way. */
export const LINK_LIMIT = 32_000;

export type LinkTheme = 'light' | 'dark';

export interface Link {
  /** The strings, as they are in the link. None when the link names none. */
  strings: string[];
  embed: boolean;
  theme: LinkTheme | null;
  /** What is wrong with the link, when something is. */
  error?: string;
}

const STRING = /^[A-Za-z0-9_-]+$/;

const ordinal = (n: number): string => {
  const tens = n % 100;
  const suffix = tens > 10 && tens < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
};

/**
 * Reads the fragment of a URL, with its # or without. Null when it isn't
 * one of ours: no g, embed or theme in it.
 */
export function parseLink(fragment: string): Link | null {
  const link: Link = { strings: [], embed: false, theme: null };
  let ours = false;
  for (const part of fragment.replace(/^#/, '').split('&')) {
    const at = part.indexOf('=');
    const key = at < 0 ? part : part.slice(0, at);
    const value = at < 0 ? '' : part.slice(at + 1);
    if (key === 'embed') {
      link.embed = value !== '0';
      ours = true;
    } else if (key === 'theme' && (value === 'light' || value === 'dark')) {
      link.theme = value;
      ours = true;
    } else if (key === 'g') {
      ours = true;
      // A dot at the end is what a sentence leaves on a link, so an empty
      // string between dots is passed over.
      const strings = value.split(SEPARATOR).filter((s) => s !== '');
      strings.forEach((s, i) => {
        if (link.error !== undefined || STRING.test(s)) return;
        const bad = /[^A-Za-z0-9_-]/.exec(s);
        const which = strings.length > 1 ? `the ${ordinal(i + 1)} string` : 'the string';
        link.error = `Character ${(bad?.index ?? 0) + 1} of ${which} in the link is "${bad?.[0] ?? ''}", and a geotini string has only A-Z, a-z, 0-9, - and _. The link was probably cut or changed on its way here.`;
      });
      if (link.error === undefined) link.strings = strings;
    }
  }
  return ours ? link : null;
}

/** The fragment for these strings, without its #. */
export function fragmentOf(
  strings: readonly string[],
  view: { embed?: boolean; theme?: LinkTheme | null } = {},
): string {
  const parts: string[] = [];
  if (strings.length > 0) parts.push(`g=${strings.join(SEPARATOR)}`);
  if (view.embed) parts.push('embed=1');
  if (view.theme) parts.push(`theme=${view.theme}`);
  return parts.join('&');
}

/**
 * How long the link of these strings is, in characters, from the lengths
 * alone: `chars` characters in `count` strings, after a page address of
 * `base` characters.
 */
export const linkLength = (base: number, chars: number, count: number): number =>
  count === 0 ? base : base + 3 + chars + count - 1;

/** The address a link starts with: the page, without a query or a fragment. */
export const baseOf = (location: { origin: string; pathname: string }): string =>
  location.origin + location.pathname;
