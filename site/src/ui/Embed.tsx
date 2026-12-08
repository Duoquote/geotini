// The strip under the map of an embedded page: the string of the geometry
// the link named, a button that copies it, and a way to the playground with
// the same document in it. A chunk of its own, for pages opened with
// embed=1 in their fragment.

import type { JSX } from 'preact';
import { fragmentOf } from '../share/link.ts';
import { doc, loadError, problem, texts } from '../state/store.ts';
import { base } from '../state/url.ts';
import '../styles/embed.css';
import { Copy } from './Copy.tsx';
import { count, n } from './format.ts';

export function Embed(): JSX.Element {
  const d = doc.value;
  // The link's strings, one to a line: what the link was read into.
  const text = texts.geotini.value;
  const strings = text.split('\n').filter((s) => s !== '');
  const failed = loadError.value?.problem ?? problem.value;
  let said: JSX.Element;
  if (failed) {
    said = (
      <p class="embed__said embed__said--error" role="alert">
        {failed.code && <span class="message__code">{failed.code} </span>}
        {failed.message}
      </p>
    );
  } else if (!d) {
    said = <p class="embed__said">{text === '' ? 'This link names no geometry.' : 'Reading'}</p>;
  } else if (strings.length === 1) {
    said = (
      <p class="embed__said embed__string" title="The geotini string of this geometry">
        {strings[0]}
      </p>
    );
  } else {
    said = (
      <p class="embed__said">
        {count(d.features, 'geometry', 'geometries')}, {n(d.sizes?.chars ?? text.length)} characters
        of geotini
      </p>
    );
  }
  return (
    <footer class="embed">
      <a
        class="embed__brand"
        href={`${base}#${fragmentOf(d ? strings : [])}`}
        target="_blank"
        rel="noopener"
        title="Open this in the geotini playground"
      >
        <img
          src={`${import.meta.env.BASE_URL}logo.webp`}
          width={20}
          height={20}
          alt=""
          decoding="async"
        />
        <span class="embed__name">geotini</span>
      </a>
      {said}
      {d && !failed && (
        <Copy
          class="icon-button"
          bare
          text={text}
          label={strings.length === 1 ? 'Copy the string' : 'Copy the strings'}
        />
      )}
    </footer>
  );
}
