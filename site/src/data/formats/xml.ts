// A small XML reader for KML and GPX. A worker has no DOMParser, and an XML
// library would be several times the size of the two readers that use this.
//
// It knows elements, attributes, text, CDATA, comments, processing
// instructions and the five named entities, and it checks that tags close
// in order. It doesn't know DTDs or namespaces: a name loses its prefix, so
// gx:coord is coord.

import { ImportError } from '../context.ts';

export interface Element {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
  /** The text directly inside, with entities decoded. */
  text: string;
}

export interface XmlHandler {
  /**
   * An element opens. Return true to have it collected: when it closes,
   * `element` is called with it and everything inside it.
   */
  open(name: string, attributes: Record<string, string>): boolean;
  element(element: Element): void;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}

const local = (name: string): string => {
  const colon = name.indexOf(':');
  return colon < 0 ? name : name.slice(colon + 1);
};

const ATTRIBUTE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Reads `xml` from start to end, telling the handler what it finds. */
export function parseXml(xml: string, handler: XmlHandler): void {
  const fail = (at: number, what: string): never => {
    const line = xml.slice(0, at).split('\n').length;
    throw new ImportError(`XML, line ${line}: ${what}`);
  };

  // The names of the open elements, and for those inside a collected one,
  // the element being built.
  const names: string[] = [];
  const building: Element[] = [];
  let i = 0;
  const length = xml.length;

  while (i < length) {
    const lt = xml.indexOf('<', i);
    // Inside a collected element every open element is being built, so
    // `building` is empty exactly when nothing is being collected.
    const current = building[building.length - 1];
    if (lt < 0) break;
    if (current && lt > i) current.text += decode(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) fail(lt, 'a comment is never closed.');
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) fail(lt, 'a CDATA section is never closed.');
      if (current) current.text += xml.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) fail(lt, 'a processing instruction is never closed.');
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      // A DOCTYPE, which may have a bracketed part with > in it.
      let depth = 0;
      let end = lt + 2;
      for (; end < length; end++) {
        const c = xml[end];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      i = end + 1;
      continue;
    }
    // A tag. Its end is the first > that isn't inside a quoted value.
    let end = lt + 1;
    let quote = '';
    for (; end < length; end++) {
      const c = xml[end];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (end >= length) fail(lt, 'a tag is never closed.');
    const tag = xml.slice(lt + 1, end);
    i = end + 1;

    if (tag.startsWith('/')) {
      const name = local(tag.slice(1).trim());
      const open = names.pop();
      if (open !== name) {
        fail(lt, open ? `</${name}> closes <${open}>.` : `</${name}> closes nothing.`);
      }
      const done = building.pop();
      if (done && building.length === 0) handler.element(done);
      continue;
    }

    const selfClosing = tag.endsWith('/');
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const space = body.search(/\s/);
    const name = local(space < 0 ? body : body.slice(0, space));
    if (name === '') fail(lt, 'a tag has no name.');
    const attributes: Record<string, string> = {};
    if (space >= 0) {
      ATTRIBUTE.lastIndex = 0;
      for (const m of body.slice(space).matchAll(ATTRIBUTE)) {
        attributes[local(m[1] ?? '')] = decode(m[2] ?? m[3] ?? '');
      }
    }
    const parent = building[building.length - 1];
    if (parent || handler.open(name, attributes)) {
      const element: Element = { name, attributes, children: [], text: '' };
      parent?.children.push(element);
      if (selfClosing) {
        if (!parent) handler.element(element);
      } else building.push(element);
    }
    if (!selfClosing) names.push(name);
  }
  if (names.length > 0) {
    fail(
      length,
      `the text ends inside <${names[names.length - 1] ?? ''}>. The file may be cut off.`,
    );
  }
}

/** The first child with this name. */
export const child = (e: Element, name: string): Element | undefined =>
  e.children.find((c) => c.name === name);

/** The children with this name. */
export const children = (e: Element, name: string): Element[] =>
  e.children.filter((c) => c.name === name);

/** The trimmed text of the first child with this name, or undefined. */
export function textOfChild(e: Element, name: string): string | undefined {
  const text = child(e, name)?.text.trim();
  return text === '' ? undefined : text;
}
