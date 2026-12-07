// The drawing tools' buttons on the map: the tools, undo and redo, and what
// can be done with the shape under way or the feature selected. A chunk of
// its own that comes once the map is there. What does the drawing
// (map/draw.ts, with terra-draw in it) is asked for by the first tool picked.

import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import type { Drawing } from '../map/draw.ts';
import {
  drawNote,
  editing,
  removeSelected as remove,
  removing,
  tool,
  underWay,
  type Tool,
} from '../state/drawing.ts';
import { redo, refused, undo } from '../state/edits.ts';
import { history, selected } from '../state/store.ts';
import { mapColors, mapEngine, theme } from '../state/ui.ts';
import '../styles/maptools.css';
import { Glyph, type GlyphName } from './Glyph.tsx';
import { Icon } from './Icon.tsx';

const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: 'edit', label: 'Edit the selected feature', key: 'E' },
  { id: 'point', label: 'Draw a point', key: 'P' },
  { id: 'line', label: 'Draw a line', key: 'L' },
  { id: 'polygon', label: 'Draw a polygon', key: 'G' },
  { id: 'rectangle', label: 'Draw a rectangle', key: 'R' },
  { id: 'circle', label: 'Draw a circle', key: 'C' },
];

const coarse = matchMedia('(pointer: coarse)').matches;
const press = coarse ? 'Tap' : 'Click';

let drawing: Drawing | null = null;
let asked = false;

/** Asks for the code that draws, once, and starts it when the map's style is in. */
function start(): void {
  const engine = mapEngine.peek();
  if (asked || !engine) return;
  asked = true;
  import('../map/draw.ts').then(
    ({ createDrawing }) => {
      const map = engine.raw();
      const begin = (): void => {
        drawing = createDrawing(engine, mapColors());
      };
      // A source can't be added before the style is there, and the map
      // only says so through a field it doesn't document.
      if ((map as unknown as { style?: { _loaded?: boolean } }).style?._loaded) begin();
      else void map.once('style.load', begin);
    },
    () => {
      asked = false;
      tool.value = null;
      drawNote.value =
        "The drawing tools didn't load. Check the connection and pick the tool again.";
    },
  );
}

function choose(id: Tool): void {
  drawNote.value = null;
  refused.value = null;
  tool.value = tool.peek() === id ? null : id;
  start();
}

function back(): void {
  if (underWay.peek()) drawing?.back();
  else void undo();
}

/** What to do next, in a sentence. */
function hint(): string {
  const note = refused.value ?? drawNote.value;
  if (note) return note;
  const going = underWay.value;
  switch (tool.value) {
    case 'point':
      return `${press} the map to add a point.`;
    case 'line':
      return !going
        ? `${press} the map to start a line.`
        : coarse
          ? 'Tap to add a position. The check finishes the line.'
          : 'Click to add a position. Enter, or a click on the last one, finishes the line.';
    case 'polygon':
      return !going
        ? `${press} the map to start a polygon.`
        : coarse
          ? 'Tap to add a position. The check closes the polygon.'
          : 'Click to add a position. Enter, or a click on the first one, closes the polygon.';
    case 'rectangle':
      return going ? `${press} the opposite corner.` : `${press} one corner of the rectangle.`;
    case 'circle':
      return going ? `${press} where its edge is.` : `${press} the center of the circle.`;
    case 'hole':
      return 'Draw the hole inside the polygon.';
    case 'edit':
      if (selected.value === null) return `${press} a feature to edit it.`;
      if (removing.value) return `${press} the position to take out.`;
      if (!editing.value) return '';
      return editing.value.lines
        ? coarse
          ? 'Drag a handle to move it. A small one adds a position.'
          : 'Drag a handle to move it. A small one adds a position, and a right click takes one out.'
        : 'Drag it to move it.';
    default:
      return '';
  }
}

function Button(props: {
  glyph?: GlyphName;
  label: string;
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
  kind?: 'go' | 'danger';
  children?: JSX.Element;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      class={props.kind ? `maptool maptool--${props.kind}` : 'maptool'}
      type="button"
      aria-label={props.label}
      title={props.title ?? props.label}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.glyph ? <Glyph name={props.glyph} /> : props.children}
    </button>
  );
}

export function MapTools(): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target;
      // A text field has the keys to itself.
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'z' && underWay.peek()) {
        // While a shape is drawn, undo takes back its last point.
        e.preventDefault();
        drawing?.back();
        return;
      }
      if (mod || e.altKey) return;
      // terra-draw has its own ear on the canvas for Enter and Escape.
      const onCanvas = t instanceof HTMLCanvasElement;
      if (e.key === 'Escape') {
        if (underWay.peek()) {
          if (!onCanvas) drawing?.cancel();
        } else if (removing.peek()) removing.value = false;
        else if (tool.peek() === 'hole') tool.value = 'edit';
        else if (tool.peek()) tool.value = null;
        else return;
      } else if (e.key === 'Enter') {
        if (!underWay.peek() || t !== document.body) return;
        drawing?.finish();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (tool.peek() !== 'edit' || selected.peek() === null) return;
        remove();
      } else {
        const picked = TOOLS.find((x) => x.key === e.key.toUpperCase());
        if (!picked) return;
        choose(picked.id);
      }
      e.preventDefault();
    };
    // Before the page's own undo (state/edits.ts) hears the key.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The tools draw in the theme's colors.
  const shade = theme.value;
  useEffect(() => {
    drawing?.setColors(mapColors());
  }, [shade]);

  const t = tool.value;
  const going = underWay.value;
  const row = selected.value;
  const e = editing.value;
  const [undone, redone] = history.value;
  const text = hint();
  const warn = (refused.value ?? drawNote.value) !== null;
  return (
    <div class="maptools" data-tool={t ?? undefined} data-drawing={going || undefined}>
      <div class="maptools__group" role="toolbar" aria-label="Drawing tools">
        {TOOLS.map((x) => (
          <Button
            key={x.id}
            glyph={x.id}
            label={x.label}
            title={coarse ? x.label : `${x.label} (${x.key})`}
            pressed={t === x.id}
            onClick={() => choose(x.id)}
          />
        ))}
      </div>
      <div class="maptools__group" role="group" aria-label="Undo and redo">
        <Button
          glyph="undo"
          label={going ? 'Take back the last point' : 'Undo'}
          title={going ? 'Take back the last point' : coarse ? 'Undo' : 'Undo (Ctrl+Z)'}
          disabled={!going && undone === 0}
          onClick={back}
        />
        <Button
          glyph="redo"
          label="Redo"
          title={coarse ? 'Redo' : 'Redo (Ctrl+Shift+Z)'}
          disabled={going || redone === 0}
          onClick={() => void redo()}
        />
      </div>
      {(going || (row !== null && (t === null || t === 'edit'))) && (
        <div class="maptools__group" role="group" aria-label={going ? 'The shape' : 'The feature'}>
          {going && (t === 'line' || t === 'polygon' || t === 'hole') && (
            <Button label="Finish the shape" kind="go" onClick={() => drawing?.finish()}>
              <Icon name="check" size={18} />
            </Button>
          )}
          {going && (
            <Button label="Give up the shape" onClick={() => drawing?.cancel()}>
              <Icon name="close" size={18} />
            </Button>
          )}
          {!going && t === 'edit' && e?.lines && (
            <Button
              glyph="unpoint"
              label="Take out a position"
              pressed={removing.value}
              onClick={() => (removing.value = !removing.peek())}
            />
          )}
          {!going && t === 'edit' && e?.polygon && (
            <Button glyph="hole" label="Cut a hole" onClick={() => (tool.value = 'hole')} />
          )}
          {!going && (
            <Button
              glyph="trash"
              label="Delete the feature"
              title={t === 'edit' && !coarse ? 'Delete the feature (Delete)' : 'Delete the feature'}
              kind="danger"
              onClick={remove}
            />
          )}
        </div>
      )}
      {text !== '' && (
        <p class={warn ? 'maptools__hint maptools__hint--warn' : 'maptools__hint'} role="status">
          {text}
        </p>
      )}
    </div>
  );
}
