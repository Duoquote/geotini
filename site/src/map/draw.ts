// Drawing and reshaping on the map, with terra-draw. A chunk of its own:
// it loads when a tool is first picked.
//
// terra-draw holds little: a shape while it is drawn, and the one feature
// that is being edited. Nothing else of the document is ever in it, so it
// costs the same for a million features as for one.
//
//   A shape that is finished leaves terra-draw at once and goes to the
//   data worker as an edit. Until the tiles have it, the map draws it from
//   a small source of its own (`pending` in map/engine.ts).
//
//   The Edit tool takes the selected feature out of the tiles (`hide`) and
//   puts its points, lines and rings into terra-draw (map/leaves.ts). Each
//   change is an edit of that one feature in the data worker. When the
//   feature is let go, it is drawn from the small source until the tiles
//   show its changes.

import { effect } from '@preact/signals';
import {
  TerraDraw,
  TerraDrawCircleMode,
  TerraDrawLineStringMode,
  TerraDrawModeUndoRedo,
  TerraDrawPointMode,
  TerraDrawPolygonMode,
  TerraDrawRectangleMode,
  TerraDrawRenderMode,
  TerraDrawSelectMode,
  type GeoJSONStoreFeatures,
  type HexColor,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import * as data from '../data/client.ts';
import { drawNote, editing, hooks, removing, tool, underWay, type Tool } from '../state/drawing.ts';
import { edit } from '../state/edits.ts';
import { doc, partial, selected } from '../state/store.ts';
import type { MapEngine } from './engine.ts';
import {
  DECIMALS,
  asHole,
  flat,
  inside,
  leaves,
  restore,
  shifted,
  unfit,
  withLeaf,
  withRing,
  without,
  type Geometry,
  type Leaf,
  type Position,
} from './leaves.ts';

/** The colors the tools draw in, from the theme's tokens. */
export interface DrawColors {
  data: string;
  selected: string;
  halo: string;
}

// A feature with more positions than this gets no handles: there would be
// two per position. It can still be moved. With more than the second
// number it isn't edited on the map at all: dragging it would write every
// one of its positions on every frame.
const HANDLES = 2000;
const MOVABLE = 50_000;

const MODES: Record<Tool, string> = {
  edit: 'select',
  point: 'point',
  line: 'linestring',
  polygon: 'polygon',
  rectangle: 'rectangle',
  circle: 'circle',
  hole: 'polygon',
};

/** One leaf of the feature being edited, as terra-draw has it. */
interface Item {
  id: string;
  leaf: Leaf;
  /** What terra-draw was given for the leaf: two dimensions, rounded. */
  given: [number, number][];
}

/** When an edit is in the document: null until the worker has answered. */
interface Mark {
  revision: number | null;
}

interface Current {
  row: number;
  /** The document's revision these leaves are of. */
  revision: number;
  geometry: Geometry;
  items: Item[];
  points: boolean;
  /** The last change made to it here. */
  mark: Mark | null;
}

/** Something the tiles don't show yet: a feature to draw, a row to hide, or both. */
interface Pending {
  feature: GeoJSON.Feature | null;
  row: number | null;
  points: boolean;
  mark: Mark;
}

export interface Drawing {
  /** Finishes the shape being drawn, as Enter does. */
  finish(): void;
  /** Gives up the shape being drawn, as Escape does. */
  cancel(): void;
  /** Takes back the last point of the shape being drawn. */
  back(): void;
  setColors(colors: DrawColors): void;
}

const toStore = (leaf: Leaf, given: [number, number][]): GeoJSONStoreFeatures['geometry'] =>
  leaf.type === 'Point'
    ? { type: 'Point', coordinates: given[0] ?? [0, 0] }
    : leaf.type === 'LineString'
      ? { type: 'LineString', coordinates: given }
      : { type: 'Polygon', coordinates: [given] };

const fromStore = (g: GeoJSONStoreFeatures['geometry']): [number, number][] =>
  (g.type === 'Point'
    ? [g.coordinates]
    : g.type === 'LineString'
      ? g.coordinates
      : (g.coordinates[0] ?? [])) as [number, number][];

/** Starts the drawing tools on a map. They follow `tool` from then on. */
export function createDrawing(engine: MapEngine, colors: DrawColors): Drawing {
  const map = engine.raw();
  const canvas = map.getCanvas();
  const coarse = matchMedia('(pointer: coarse)').matches;
  // How near a press has to be to a handle, or to the point that closes a
  // shape. A finger needs more room than a pointer.
  const reach = coarse ? 28 : 14;

  const styles = (c: DrawColors) => {
    const data = c.data as HexColor;
    const line = c.selected as HexColor;
    const halo = c.halo as HexColor;
    const handle = coarse ? 8 : 6;
    const closing = {
      closingPointColor: halo,
      closingPointWidth: handle,
      closingPointOutlineColor: line,
      closingPointOutlineWidth: 2,
    };
    const area = { fillColor: data, fillOpacity: 0.25, outlineColor: line, outlineWidth: 3 };
    return {
      point: {
        pointColor: data,
        pointWidth: coarse ? 8 : 6,
        pointOutlineColor: line,
        pointOutlineWidth: 2,
      },
      linestring: { lineStringColor: line, lineStringWidth: 3, ...closing },
      polygon: { ...area, ...closing },
      rectangle: area,
      circle: area,
      bulk: {
        pointColor: data,
        pointWidth: 6,
        pointOutlineColor: line,
        pointOutlineWidth: 2,
        lineStringColor: line,
        lineStringWidth: 3,
        polygonFillColor: data,
        polygonFillOpacity: 0.25,
        polygonOutlineColor: line,
        polygonOutlineWidth: 3,
      },
      select: {
        selectedPointColor: data,
        selectedPointWidth: coarse ? 10 : 8,
        selectedPointOutlineColor: line,
        selectedPointOutlineWidth: 3,
        selectedLineStringColor: line,
        selectedLineStringWidth: 3,
        selectedPolygonColor: data,
        selectedPolygonFillOpacity: 0.3,
        selectedPolygonOutlineColor: line,
        selectedPolygonOutlineWidth: 3,
        selectionPointColor: halo,
        selectionPointWidth: handle,
        selectionPointOutlineColor: line,
        selectionPointOutlineWidth: 2,
        midPointColor: line,
        midPointOpacity: 0.55,
        midPointWidth: coarse ? 6 : 4,
        midPointOutlineColor: halo,
        midPointOutlineWidth: 1,
      },
    };
  };
  let look = styles(colors);

  // Everything of a line or a polygon can be changed: its place, each
  // position, and a new position pulled out of the middle of a side.
  const reshape = {
    feature: {
      draggable: true,
      coordinates: { draggable: true, midpoints: { draggable: true }, deletable: true },
    },
  };
  const move = { feature: { draggable: true } };

  const draw = new TerraDraw({
    adapter: new TerraDrawMapLibreGLAdapter({
      map,
      coordinatePrecision: DECIMALS,
      // A finger never holds as still as a pointer: a tap that slides a
      // few pixels is still a tap.
      minPixelDragDistance: coarse ? 8 : 3,
      minPixelDragDistanceDrawing: coarse ? 12 : 8,
      minPixelDragDistanceSelecting: coarse ? 8 : 3,
    }),
    // The features here have no use for the times terra-draw would stamp on them.
    tracked: false,
    // Undo while a shape is drawn takes back its last point.
    undoRedo: { modeLevel: new TerraDrawModeUndoRedo() },
    modes: [
      new TerraDrawPointMode({ styles: look.point }),
      new TerraDrawLineStringMode({ pointerDistance: reach, styles: look.linestring }),
      new TerraDrawPolygonMode({ pointerDistance: reach, styles: look.polygon }),
      new TerraDrawRectangleMode({ styles: look.rectangle }),
      new TerraDrawCircleMode({ styles: look.circle }),
      // A feature too big for handles: it is shown, and can be moved.
      new TerraDrawRenderMode({ modeName: 'bulk', styles: look.bulk }),
      new TerraDrawSelectMode({
        pointerDistance: reach,
        // Escape and Delete are the page's to handle: they mean the
        // document's feature, not terra-draw's.
        keyEvents: null,
        flags: { point: move, linestring: reshape, polygon: reshape, bulk: move },
        styles: look.select,
      }),
    ],
  });
  draw.start();

  let current: Current | null = null;
  let waiting: Pending[] = [];
  let drawnRevision = 0;
  // Edits made here that the worker hasn't answered yet. While there are
  // any, a new revision of the document is one of them, not news.
  let own = 0;
  let loads = 0;
  // Where the map was last pressed.
  let pressed: [number, number] | null = null;

  /** Tells the map what the tiles must not draw, and what it draws for them. */
  const settle = (): void => {
    waiting = waiting.filter((p) => p.mark.revision === null || p.mark.revision > drawnRevision);
    const rows = waiting.flatMap((p) => (p.row === null ? [] : [p.row]));
    if (current) rows.push(current.row);
    engine.hide([...new Set(rows)], (current?.points ?? false) || waiting.some((p) => p.points));
    engine.pending(waiting.flatMap((p) => (p.feature ? [p.feature] : [])));
  };
  engine.onDrawn((revision) => {
    drawnRevision = Math.max(drawnRevision, revision);
    if (waiting.length > 0) settle();
  });

  /**
   * Sends an edit, and says in `mark` which revision it became. With
   * `again`, the feature being edited is taken from the document anew once
   * the edit is in: it has other parts now.
   */
  const commit = (op: Parameters<typeof edit>[0], mark: Mark, again = false): void => {
    own++;
    void edit(op).then((ok) => {
      own--;
      mark.revision = ok ? (doc.peek()?.revision ?? 0) : 0;
      // An edit the worker refused: show what the document really has.
      const stale = again || !ok;
      if (current?.mark === mark) current.revision = stale ? -1 : mark.revision;
      settle();
      if (stale) sync();
    });
  };

  /**
   * Lets go of the feature being edited. The map draws it until the tiles
   * show its last change, or until `until` says so.
   */
  const release = (until: Mark | null = null): void => {
    const c = current;
    if (!c) return;
    current = null;
    editing.value = null;
    removing.value = false;
    draw.removeFeatures(c.items.map((i) => i.id).filter((id) => draw.hasFeature(id)));
    const mark = until ?? c.mark;
    if (mark && (mark.revision === null || mark.revision > drawnRevision)) {
      waiting.push({
        feature: { type: 'Feature', properties: {}, geometry: c.geometry as GeoJSON.Geometry },
        row: c.row,
        points: c.points,
        mark,
      });
    }
    settle();
  };

  /**
   * Takes a row out of the tiles and into terra-draw. `mark` is a change
   * to it that the tiles are still to show, and `bridge` what stands in
   * for it on the map while it is asked for.
   */
  const load = async (
    row: number,
    revision: number,
    mark: Mark | null,
    bridge: Mark | null,
  ): Promise<void> => {
    const token = ++loads;
    const feature = (await data.feature(row)) as { geometry: Geometry | null } | null;
    if (bridge) bridge.revision = 0;
    queueMicrotask(settle);
    if (token !== loads || wants() !== row || current) return;
    // Where else its positions can be changed, when the document's text
    // is short enough to be in the editor.
    const inText = (): string =>
      partial.geojson.peek() === null ? ' The GeoJSON tab can edit its positions.' : '';
    const cannot = (why: string): void => {
      drawNote.value = `This feature can't be changed on the map. ${why}${inText()}`;
    };
    const geometry = feature?.geometry ?? null;
    const parts = leaves(geometry);
    if (parts.length === 0) {
      cannot('It has no positions.');
      return;
    }
    const bad = parts.map(unfit).find((why) => why !== null);
    if (bad) {
      cannot(bad);
      return;
    }
    let positions = 0;
    for (const leaf of parts) positions += leaf.positions.length;
    if (positions > MOVABLE) {
      cannot(
        `It has ${positions.toLocaleString('en-US')} positions, and the map tools stop at ${MOVABLE.toLocaleString('en-US')}.`,
      );
      return;
    }
    const bulk = positions > HANDLES;
    const items = parts.map((leaf): Item => ({
      id: String(draw.getFeatureId()),
      leaf,
      given: flat(leaf.positions),
    }));
    const results = draw.addFeatures(
      items.map((item) => ({
        type: 'Feature',
        id: item.id,
        properties: { mode: bulk ? 'bulk' : item.leaf.type.toLowerCase() },
        geometry: toStore(item.leaf, item.given),
      })),
    );
    const refusedOne = results.find((r) => !r.valid);
    if (refusedOne) {
      draw.removeFeatures(items.map((i) => i.id).filter((id) => draw.hasFeature(id)));
      cannot(`${refusedOne.reason ?? 'The tools refuse it'}.`);
      return;
    }
    current = {
      row,
      revision,
      geometry: geometry ?? { type: 'GeometryCollection', geometries: [] },
      items,
      points: parts.some((leaf) => leaf.type === 'Point'),
      mark,
    };
    drawNote.value = bulk
      ? `This feature has ${positions.toLocaleString('en-US')} positions. It can be moved here.${inText()}`
      : null;
    editing.value = {
      row,
      lines: !bulk && parts.some((leaf) => leaf.type !== 'Point'),
      polygon: parts.some((leaf) => leaf.type === 'Polygon'),
    };
    settle();
    // The handles are there at once: those of the part that was pressed,
    // the innermost ring around that place, or of the first part. A press
    // on another part gives the handles to that one.
    let first = items[0];
    const at = pressed;
    if (at) {
      for (const item of items) {
        if (item.leaf.type === 'Polygon' && inside(at, item.given)) first = item;
      }
    }
    if (first && tool.peek() === 'edit') draw.selectFeature(first.id);
  };

  /** The row the Edit tool should have, or null. */
  const wants = (): number | null => {
    const t = tool.peek();
    return t === 'edit' || t === 'hole' ? selected.peek() : null;
  };

  /** Brings what terra-draw holds in line with the tool, the selection and the document. */
  function sync(): void {
    const row = wants();
    const revision = doc.peek()?.revision ?? 0;
    if (current?.row === row && (current.revision === revision || own > 0)) return;
    if (current === null && row === null) return;
    // The same feature after a change made elsewhere, an undo say: it
    // stays as it is on the map for the moment it takes to ask for it, and
    // what the tiles are still to show of it goes with the new one.
    const again = current !== null && current.row === row;
    const mark = again ? (current?.mark ?? null) : null;
    const bridge: Mark | null = again ? { revision: null } : null;
    release(bridge);
    drawNote.value = null;
    if (row !== null) void load(row, revision, mark, bridge);
  }

  // A shape was finished: it becomes a feature of the document, or a hole
  // of the polygon being edited.
  const finished = (id: string): void => {
    const made = draw.getSnapshotFeature(id);
    draw.removeFeatures([id]);
    if (!made) return;
    if (tool.peek() === 'hole') {
      const ring = fromStore(made.geometry);
      const c = current;
      const into = c?.items.find(
        (i) => i.leaf.type === 'Polygon' && !i.leaf.hole && ring[0] && inside(ring[0], i.given),
      );
      tool.value = 'edit';
      if (!c || !into) {
        drawNote.value = 'A hole starts inside the polygon it is cut from. Nothing was changed.';
        return;
      }
      c.geometry = withRing(c.geometry, into.leaf.path, asHole(ring)) ?? c.geometry;
      const mark: Mark = { revision: null };
      c.mark = mark;
      // The ring is a part of the feature now: its parts are taken in again.
      commit({ t: 'geometry', row: c.row, geometry: c.geometry }, mark, true);
      return;
    }
    const geometry = made.geometry as unknown as GeoJSON.Geometry;
    const mark: Mark = { revision: null };
    waiting.push({
      feature: { type: 'Feature', properties: {}, geometry },
      row: null,
      points: false,
      mark,
    });
    settle();
    commit({ t: 'add', geometry }, mark);
  };

  // A part of the feature being edited was moved or reshaped.
  const reshaped = (id: string, action: string): void => {
    const c = current;
    const item = c?.items.find((i) => i.id === id);
    const now = draw.getSnapshotFeature(id);
    if (!c || !item || !now) return;
    const after = fromStore(now.geometry);
    let geometry = c.geometry;
    // Dragging one part moves the feature: the others follow, a hole with
    // its polygon and a polygon with the others of its MultiPolygon.
    const [from] = item.given;
    const [to] = after;
    if (action === 'dragFeature' && item.leaf.type !== 'Point' && from && to) {
      for (const other of c.items) {
        if (other === item) continue;
        const moved = shifted(other.leaf.positions, from, to);
        other.leaf = { ...other.leaf, positions: moved };
        other.given = flat(moved);
        draw.updateFeatureGeometry(other.id, toStore(other.leaf, other.given));
        geometry = withLeaf(geometry, other.leaf.path, moved);
      }
    }
    const positions = restore(item.leaf.positions, item.given, after);
    item.leaf = { ...item.leaf, positions };
    item.given = after;
    c.geometry = withLeaf(geometry, item.leaf.path, positions);
    const mark: Mark = { revision: null };
    c.mark = mark;
    commit({ t: 'geometry', row: c.row, geometry: c.geometry }, mark);
  };

  draw.on('finish', (id, context) => {
    // After terra-draw has finished with the feature itself.
    queueMicrotask(() => {
      if (context.action === 'draw') finished(String(id));
      else reshaped(String(id), context.action);
    });
  });
  draw.on('change', () => {
    underWay.value = draw.getModeState() === 'drawing';
  });

  // The next press on a position takes it out. terra-draw does this on a
  // right click, which a finger doesn't have, so the press is caught on
  // its way to the canvas and never reaches terra-draw.
  const holder = map.getCanvasContainer();
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent): void => {
    if (!e.isPrimary) return;
    const box = canvas.getBoundingClientRect();
    const place = map.unproject([e.clientX - box.left, e.clientY - box.top]);
    pressed = [place.lng, place.lat];
    if (!removing.peek()) return;
    e.stopPropagation();
    down = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: PointerEvent): void => {
    if (!removing.peek() || !e.isPrimary) return;
    e.stopPropagation();
    const start = down;
    down = null;
    // A drag moved the map. Only a press in one place is meant.
    if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) return;
    const c = current;
    if (!c) return;
    const box = canvas.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    let best: { item: Item; index: number } | null = null;
    let nearest = reach;
    for (const item of c.items) {
      if (item.leaf.type === 'Point') continue;
      item.given.forEach((p, index) => {
        const at = map.project(p);
        const d = Math.hypot(at.x - x, at.y - y);
        if (d < nearest) {
          nearest = d;
          best = { item, index };
        }
      });
    }
    removing.value = false;
    const hit = best as { item: Item; index: number } | null;
    if (!hit) {
      drawNote.value = 'No position was there. Nothing was taken out.';
      return;
    }
    const positions = without(hit.item.leaf, hit.index);
    if (!positions) {
      drawNote.value =
        hit.item.leaf.type === 'Polygon'
          ? 'A ring needs three positions. To remove the feature, delete it.'
          : 'A line needs two positions. To remove the feature, delete it.';
      return;
    }
    drawNote.value = null;
    hit.item.leaf = { ...hit.item.leaf, positions };
    hit.item.given = flat(positions);
    draw.updateFeatureGeometry(hit.item.id, toStore(hit.item.leaf, hit.item.given));
    c.geometry = withLeaf(c.geometry, hit.item.leaf.path, positions);
    const mark: Mark = { revision: null };
    c.mark = mark;
    commit({ t: 'geometry', row: c.row, geometry: c.geometry }, mark);
  };
  holder.addEventListener('pointerdown', onDown, true);
  holder.addEventListener('pointerup', onUp, true);

  // terra-draw listens for keys on the canvas. A key from anywhere else on
  // the page is handed to it there.
  const key = (name: string): void => {
    canvas.dispatchEvent(new KeyboardEvent('keyup', { key: name }));
  };

  effect(() => {
    const t = tool.value;
    const mode = t ? MODES[t] : 'static';
    if (draw.getMode() !== mode) draw.setMode(mode);
    // For the tests: the tools are here, and which one is on.
    map.getContainer().dataset.draw = mode;
    underWay.value = false;
    if (t !== 'edit') removing.value = false;
    // While a tool is picked, a click on the map is the tool's: only the
    // Edit tool lets one through, to pick another feature, when it isn't
    // on the feature being edited or one of its handles.
    engine.guard(
      t === null
        ? null
        : (e) =>
            tool.peek() !== 'edit' ||
            removing.peek() ||
            draw.getFeaturesAtPointerEvent(e, {
              pointerDistance: reach,
              ignoreSelectFeatures: false,
            }).length > 0,
    );
  });
  effect(() => {
    // Read, so that this runs for each of them.
    const seen = [tool.value, selected.value, doc.value?.revision];
    if (seen.length > 0) queueMicrotask(sync);
  });

  // Deleting the selected feature, from the tools or from the table.
  hooks.remove = () => {
    const row = selected.peek();
    if (row === null) return;
    const mark: Mark = { revision: null };
    const c = current;
    if (c?.row === row) {
      // Its place stays empty until the tiles have dropped it.
      current = null;
      editing.value = null;
      draw.removeFeatures(c.items.map((i) => i.id).filter((id) => draw.hasFeature(id)));
      waiting.push({ feature: null, row, points: c.points, mark });
      settle();
    }
    commit({ t: 'delete', rows: [row] }, mark);
  };

  return {
    finish: () => key('Enter'),
    cancel: () => key('Escape'),
    back: () => void draw.undo(),
    setColors(next) {
      look = styles(next);
      draw.updateModeOptions<typeof TerraDrawPointMode>('point', { styles: look.point });
      draw.updateModeOptions<typeof TerraDrawLineStringMode>('linestring', {
        styles: look.linestring,
      });
      draw.updateModeOptions<typeof TerraDrawPolygonMode>('polygon', { styles: look.polygon });
      draw.updateModeOptions<typeof TerraDrawRectangleMode>('rectangle', {
        styles: look.rectangle,
      });
      draw.updateModeOptions<typeof TerraDrawCircleMode>('circle', { styles: look.circle });
      draw.updateModeOptions<typeof TerraDrawRenderMode>('bulk', { styles: look.bulk });
      draw.updateModeOptions<typeof TerraDrawSelectMode>('select', { styles: look.select });
    },
  };
}

export type { Position };
