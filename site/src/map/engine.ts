// The map. Everything that imports MapLibre is in this file and what it
// imports, and the app loads it with a dynamic import, so MapLibre is a chunk
// of its own that the panel never waits for.
//
// This file knows nothing about the app's state: MapView feeds it.
//
// The document is drawn from a vector source whose tiles come from our own
// tiler worker, through a protocol registered here. MapLibre's GeoJSON
// source would hand a copy of the parsed data back to the main thread;
// with this, a tile's bytes pass through it and nothing else does.

import {
  AttributionControl,
  Map as MapLibreMap,
  NavigationControl,
  addProtocol,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  type MapSourceDataEvent,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../styles/map.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { MAX_ZOOM } from './constants.ts';

setWorkerUrl(workerUrl);

export type Theme = 'light' | 'dark';

/** A point of the map in pixels, or the two corners of a box. */
export type Area = [number, number] | [[number, number], [number, number]];

export type TileLoader = (
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
) => Promise<ArrayBuffer>;

/** The colors of the document on the map, from the theme's tokens. */
export interface Colors {
  /** The features. */
  data: string;
  /** The outline of the selected one. */
  selected: string;
  /** The ring around a point, which sets it off from the map under it. */
  halo: string;
}

export interface MapEngine {
  /**
   * The tiler has a new document: draw it. `revision` is written to the
   * container's `data-drawn` once the map has drawn it. With `reload`
   * false the tiles on the map are already those of this revision: an edit
   * that changed no geometry.
   */
  refresh(revision: number, reload?: boolean): void;
  /** The MapLibre map itself, for the drawing tools (map/draw.ts). */
  raw(): MapLibreMap;
  /**
   * Rows that are not drawn from the tiles: the feature being edited, and
   * ones whose change the tiles don't have yet. `points` says whether any
   * of them has points, which are hidden by a filter and not by a state.
   */
  hide(rows: number[], points: boolean): void;
  /**
   * Features drawn from a small source of their own until the tiles have
   * them: what was just drawn or changed.
   */
  pending(features: GeoJSON.Feature[]): void;
  /** Called with a revision each time the map has drawn one. */
  onDrawn(listener: (revision: number) => void): void;
  /**
   * While a drawing tool is in use it is asked about every click, and a
   * click it claims picks nothing. Null when no tool is.
   */
  guard(claims: ((e: MouseEvent) => boolean) | null): void;
  /**
   * Move the view to west, south, east, north. For one feature, as opposed
   * to the document, a point is gone to at a zoom that shows it among its
   * neighbours.
   */
  fit(bounds: [number, number, number, number], feature?: boolean): void;
  /** Switch the basemap and the colors of the data. */
  setTheme(theme: Theme, colors: Colors): void;
  /**
   * Draw this row as the selected one, or none. `at` is where the row is
   * when it is a single position: it gets a marker of its own, since a tile
   * may have left the point out for a neighbour 2 px away.
   */
  select(row: number | null, points?: GeoJSON.Geometry | null): void;
  /** Where a longitude and latitude is on the map, in pixels. */
  project(lng: number, lat: number): [number, number];
  /** Keep this many pixels at the bottom of the map out of the view's center. */
  setCover(bottom: number): void;
  /** The rows of the features drawn at a point or in a box of the map, or anywhere on it. */
  rowsAt(area?: Area): number[];
  destroy(): void;
}

// OpenFreeMap: no key, no account. The attribution comes from the styles.
const STYLES: Record<Theme, string> = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const SOURCE = 'doc';
const MARKER = 'doc-selected';
const PENDING = 'doc-pending';
const WARM = 'doc-warm';
// What terra-draw's sources and layers start with.
const DRAWN = 'td-';
const PROTOCOL = 'geotini-doc';
// The points of a tile are in one of two layers, by its zoom: see overZoom.
const LAYERS = ['doc-fill', 'doc-line', 'doc-point-0', 'doc-point-1'];
// The layer of the tiles whose features know that they are selected.
const STATE_LAYER = 'shape';

// One loader for the page: MapLibre keeps protocols in one place for all
// maps, and there is one map.
let loader: TileLoader | null = null;
addProtocol(PROTOCOL, async (request, abort) => {
  const [z = 0, x = 0, y = 0] = request.url
    .slice(PROTOCOL.length + 3)
    .split('/')
    .map(Number);
  return { data: loader ? await loader(z, x, y, abort.signal) : new ArrayBuffer(0) };
});

type Expression = ExpressionSpecification;

const SELECTED: Expression = ['boolean', ['feature-state', 'selected'], false];
// A feature that is being edited is drawn by the drawing tools, and one
// whose change the tiles don't have yet from a source of its own.
const HIDDEN: Expression = ['boolean', ['feature-state', 'hidden'], false];

// How a point looks is worked out by the tiler, which knows its tile's zoom
// and what is around the point: `r0` and `h0` are its radius in px and its
// haze at the tile's zoom, `r1` and `h1` at the next (map/tiler.ts). Haze is
// 0 for a point that is drawn solid and 1 for one of a field that is just
// full. The paint below only reads them. Every tile comes with the paint's
// expressions, and reading those back takes the main thread a time that
// grows with their size: with the same arithmetic in the style, the tiles of
// a file cost the main thread 5 times what they cost now.

// How much of the color a point has at no haze, and at all of it. Less on
// the dark map: coral on black is 8:1 where coral on the light basemap is
// 3.4:1, so the same share of the color was a much heavier slab there, and
// on the dark map it is drawn over the names.
const SOLID = 0.95;
const HAZY: Record<Theme, number> = { light: 0.46, dark: 0.3 };

// MapLibre works a paint that depends on both the zoom and the feature out
// at the tile's own zoom and at the next one, and draws what is between. A
// tile of zoom 4 wants its own look at zoom 4 and its grown one at 5, and a
// tile of zoom 5 wants its own at 5. One expression can't say both, and a
// style can't ask a tile its zoom. So the tiler puts the points of even and
// odd zooms in two layers, and `odd` says which of them a paint is for.
function overZoom(odd: boolean, own: Expression, grown: Expression): Expression {
  const stops: (number | Expression)[] = [];
  // One past the deepest tiles: those are stretched from there on, and
  // their points look the same at both ends.
  for (let zoom = 0; zoom <= MAX_ZOOM + 1; zoom++) {
    stops.push(zoom, (zoom % 2 === 1) === odd ? own : grown);
  }
  return ['interpolate', ['linear'], ['zoom'], ...stops] as Expression;
}

const opacityOf = (haze: string, theme: Theme): Expression => [
  'interpolate',
  ['linear'],
  ['get', haze],
  0,
  SOLID,
  1,
  HAZY[theme],
];

// The ring around a point sets it off from the map. Only a point that
// stands apart has one, which is one drawn big: around crowded points a
// hundred thousand rings were a field of ring with no point showing.
const ring = (width: number): Expression => [
  'interpolate',
  ['linear'],
  ['get', 'r0'],
  1.5,
  0,
  2.8,
  width,
];

// WebGL makes a layer's program the first time the layer has something to
// draw, and waits for it: 20 ms of the main thread for the four programs of
// a document's fill, outline, line and circles, with the CPU slowed 4 times.
// That was in the frame that first drew a file's tiles, which is the frame
// that also takes their buffers. So the map starts with the same layers once
// more over two features of its own, and makes the programs while nothing
// else wants the frame. Nothing shows of the two: the polygon is hidden the
// way an edited feature is, and the point has no size.
const WARM_DATA: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 1,
      properties: {},
      // Most of the world, so that it is in view wherever the map is.
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-179, -84],
            [179, -84],
            [179, 84],
            [-179, 84],
            [-179, -84],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 2,
      properties: { r0: 0, r1: 0, h0: 0, h1: 0 },
      geometry: { type: 'Point', coordinates: [0, 0] },
    },
  ],
};
const WARM_LAYERS = ['fill', 'line', 'circle'].map((type) => `${WARM}-${type}`);

/**
 * The first three of the document's layers, over the source above. A program
 * is kept by the kind of each paint property (the same for every feature,
 * by feature, by feature and zoom), so these have the paints of the layers
 * they stand in for, to the letter.
 */
const warmLayers = (ours: LayerSpecification[]): LayerSpecification[] =>
  ours.slice(0, 3).map((layer) => {
    const copy = { ...layer, id: `${WARM}-${layer.type}`, source: WARM } as Record<string, unknown>;
    delete copy['source-layer'];
    // The corners of a polygon are points to a circle layer.
    if (layer.type === 'circle') copy.filter = ['==', '$type', 'Point'];
    return copy as unknown as LayerSpecification;
  });

// The layers of the tiler: lines and polygons in `shape`, points in `point0`
// and `point1`.
function dataLayers(theme: Theme, colors: Colors, hiddenPoints: number[]): LayerSpecification[] {
  const { data, selected, halo } = colors;
  // The point layers ask nothing of a feature's state (see below), so a
  // hidden point is filtered out. That lays the tiles on screen out again,
  // in MapLibre's workers.
  const shown =
    hiddenPoints.length > 0
      ? { filter: ['!', ['in', ['id'], ['literal', hiddenPoints]]] as Expression }
      : {};
  return [
    {
      id: 'doc-fill',
      type: 'fill',
      source: SOURCE,
      'source-layer': 'shape',
      filter: ['==', '$type', 'Polygon'],
      paint: { 'fill-color': data, 'fill-opacity': ['case', HIDDEN, 0, SELECTED, 0.4, 0.16] },
    },
    {
      id: 'doc-line',
      type: 'line',
      source: SOURCE,
      'source-layer': 'shape',
      filter: ['in', '$type', 'Polygon', 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['case', SELECTED, selected, data],
        'line-width': ['case', SELECTED, 4, 2],
        'line-opacity': ['case', HIDDEN, 0, 1],
      },
    },
    ...[0, 1].map((odd): LayerSpecification => ({
      id: `doc-point-${odd}`,
      type: 'circle',
      source: SOURCE,
      'source-layer': `point${odd}`,
      ...shown,
      paint: {
        'circle-radius': overZoom(odd === 1, ['get', 'r0'], ['get', 'r1']),
        'circle-color': data,
        // Nothing here asks whether the point is selected. With that in
        // the paint, the frame that first showed a million points was 35 ms
        // of the main thread on desktop and 45 to 54 ms with the CPU slowed
        // 4 times, and it is 11 to 38 ms without. The selected point is
        // drawn by the layer after this one.
        'circle-opacity': overZoom(odd === 1, opacityOf('h0', theme), opacityOf('h1', theme)),
        'circle-stroke-color': halo,
        // No ring zoomed out, where it would be most of a point.
        'circle-stroke-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          7,
          0,
          10,
          ring(1),
          13,
          ring(2),
        ],
      },
    })),
    {
      // The points of the selected feature, drawn whatever the tiles kept.
      id: 'doc-selected-point',
      type: 'circle',
      source: MARKER,
      filter: ['==', '$type', 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 5.5, 9, 6, 13, 7.5],
        'circle-color': data,
        'circle-stroke-color': selected,
        'circle-stroke-width': 2.5,
      },
    },
    // What was just drawn or changed, until the tiles have it.
    {
      id: 'doc-pending-fill',
      type: 'fill',
      source: PENDING,
      filter: ['==', '$type', 'Polygon'],
      paint: { 'fill-color': data, 'fill-opacity': 0.16 },
    },
    {
      id: 'doc-pending-line',
      type: 'line',
      source: PENDING,
      filter: ['in', '$type', 'Polygon', 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': data, 'line-width': 2 },
    },
    {
      id: 'doc-pending-point',
      type: 'circle',
      source: PENDING,
      filter: ['==', '$type', 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3, 9, 3.5, 13, 5],
        'circle-color': data,
        'circle-stroke-color': halo,
        'circle-stroke-width': 1,
      },
    },
  ];
}

/**
 * The basemap's layers with ours among them: over its land, water and
 * roads, and under its names. A dense document then still shows where it
 * is, because the names of the places are written across it.
 */
function underLabels(base: LayerSpecification[], ours: LayerSpecification[]): LayerSpecification[] {
  const first = base.findIndex((layer) => layer.type === 'symbol');
  if (first < 0) return [...base, ...ours];
  return [...base.slice(0, first), ...ours, ...base.slice(first)];
}

export interface MapOptions {
  theme: Theme;
  colors: Colors;
  cover: number;
  /** Called with the row of the feature that was clicked or tapped, or null for none. */
  pick: (row: number | null) => void;
  /** Where the document's tiles come from. */
  tile: TileLoader;
  /** The deepest zoom the tiler cuts tiles for. */
  maxZoom: number;
  /**
   * For a map inside another page: the wheel zooms it only with Ctrl held,
   * and it takes two fingers to move it, so the page around it still scrolls.
   */
  cooperative?: boolean;
}

/**
 * On a narrow map the attribution is MapLibre's compact one: shown when the
 * map appears, then folded into its (i) button. MapLibre folds it when the
 * map is dragged; this also folds it after five seconds and on any other
 * use of the map, which is what OpenStreetMap's attribution guidelines
 * allow. Opening it with the button keeps it open.
 */
function foldAttribution(map: MapLibreMap, container: HTMLElement): () => void {
  let timer = 0;
  let byUser = false;
  const shown = (el: Element): boolean => el.classList.contains('maplibregl-compact-show');
  const fold = (): void => {
    const el = container.querySelector('.maplibregl-ctrl-attrib');
    if (el && shown(el) && !byUser) el.classList.remove('maplibregl-compact-show');
  };
  const onClick = (e: Event): void => {
    if (e.target instanceof Element && e.target.closest('.maplibregl-ctrl-attrib-button')) {
      byUser = true;
    }
  };
  // The control gets its class when the style's attribution arrives, and
  // again when the map becomes narrow.
  const observer = new MutationObserver(() => {
    const el = container.querySelector('.maplibregl-ctrl-attrib');
    if (!el) return;
    if (!shown(el)) {
      byUser = false;
      window.clearTimeout(timer);
      timer = 0;
    } else if (timer === 0 && !byUser) timer = window.setTimeout(fold, 5000);
  });
  observer.observe(container, { subtree: true, attributes: true, attributeFilter: ['class'] });
  container.addEventListener('click', onClick, true);
  map.on('click', fold);
  map.on('zoomstart', (e) => {
    if ('originalEvent' in e && e.originalEvent) fold();
  });
  return () => {
    observer.disconnect();
    window.clearTimeout(timer);
    container.removeEventListener('click', onClick, true);
  };
}

/** Starts the map. Throws when the browser has no WebGL. */
export function createMap(container: HTMLElement, options: MapOptions): MapEngine {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const narrow = matchMedia('(max-width: 719px)').matches;
  loader = options.tile;

  const map = new MapLibreMap({
    container,
    center: [12, 30],
    zoom: 1.2,
    // A flat, north-up map: rotating and tilting add nothing to checking a
    // geometry, and they cost two gestures on a phone.
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    maxPitch: 0,
    attributionControl: false,
    cooperativeGestures: options.cooperative === true,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
  // No `compact` means the full text on a wide map and the compact form on
  // one up to 640 px wide. The link to MapLibre is a courtesy and not a
  // licence term, so a phone, where it would make a second line, goes
  // without it. The basemap's own attribution is always there.
  map.addControl(
    new AttributionControl(
      narrow ? {} : { customAttribution: '<a href="https://maplibre.org/">MapLibre</a>' },
    ),
    'bottom-right',
  );
  const unfold = foldAttribution(map, container);

  // What the tests and the screenshots wait on: whether the map has
  // finished drawing, and where it is looking.
  const mark = (idle: boolean): void => {
    container.dataset.idle = String(idle);
    const c = map.getCenter();
    container.dataset.view = [c.lng.toFixed(5), c.lat.toFixed(5), map.getZoom().toFixed(2)].join(
      ',',
    );
  };
  mark(false);
  // What the map has been asked for and hasn't started on (`later` below).
  // It isn't at rest while there is any: a frame between two of them is
  // drawn and loaded, and a test that looked then saw the document's tiles
  // asked for and the map not yet gone to them.
  let queued = 0;
  map.on('idle', () => {
    if (queued === 0) mark(true);
  });
  map.on('movestart', () => mark(false));
  map.on('dataloading', () => mark(false));

  // The revision asked for with refresh(), until a frame has been drawn
  // with all of its tiles in.
  let awaited = 0;
  const drawnListeners: ((revision: number) => void)[] = [];
  map.on('render', () => {
    if (awaited === 0 || !map.getSource(SOURCE) || !map.isSourceLoaded(SOURCE)) return;
    const revision = awaited;
    container.dataset.drawn = String(revision);
    awaited = 0;
    for (const listener of drawnListeners) listener(revision);
  });

  // The selection: a row, and its geometry when it has points. Lines and
  // polygons are told through feature state, and points are drawn again
  // from a source of their own.
  let selectedRow: number | null = null;
  let selectedPoints: GeoJSON.Geometry | null = null;
  // The rows that aren't drawn from the tiles, and whether a filter keeps
  // their points out too.
  let hidden: number[] = [];
  let hiddenPoints: number[] = [];
  let waiting: GeoJSON.Feature[] = [];
  let colors = options.colors;
  const marker = (): GeoJSON.FeatureCollection => ({
    type: 'FeatureCollection',
    features:
      selectedPoints && selectedRow !== null && !hidden.includes(selectedRow)
        ? [{ type: 'Feature', properties: {}, geometry: selectedPoints }]
        : [],
  });
  const flag = (row: number | null, key: 'selected' | 'hidden', on: boolean): void => {
    if (row === null || !map.getSource(SOURCE)) return;
    const feature = { source: SOURCE, sourceLayer: STATE_LAYER, id: row };
    if (on) map.setFeatureState(feature, { [key]: true });
    else map.removeFeatureState(feature, key);
  };

  // The layers that are there to have their programs made (WARM_DATA) go
  // once a frame has drawn them.
  let warmed = false;
  const onWarm = (e: MapSourceDataEvent): void => {
    if (e.sourceId !== WARM || !map.isSourceLoaded(WARM)) return;
    map.off('sourcedata', onWarm);
    void map.once('render', () => {
      warmed = true;
      for (const id of WARM_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(WARM)) map.removeSource(WARM);
    });
  };
  map.on('sourcedata', onWarm);

  // Our source and layers ride along with every basemap, so a theme switch
  // doesn't have to add them again after the new style has loaded. So do
  // the drawing tools' own, which a new style would otherwise drop in the
  // middle of a drawing.
  const applyStyle = (theme: Theme): void => {
    // A new style starts without the states of the old one's features.
    void map.once('style.load', () => {
      flag(selectedRow, 'selected', true);
      for (const row of hidden) flag(row, 'hidden', true);
      if (!warmed) map.setFeatureState({ source: WARM, id: 1 }, { hidden: true });
    });
    map.setStyle(STYLES[theme], {
      transformStyle: (previous, next): StyleSpecification => {
        const drawn = previous?.layers.filter((layer) => layer.id.startsWith(DRAWN)) ?? [];
        const drawnSources = Object.fromEntries(
          Object.entries(previous?.sources ?? {}).filter(([id]) => id.startsWith(DRAWN)),
        );
        const ours = dataLayers(theme, colors, hiddenPoints);
        if (!warmed) drawn.push(...warmLayers(ours));
        return {
          ...next,
          sources: {
            ...next.sources,
            ...drawnSources,
            ...(warmed ? {} : { [WARM]: { type: 'geojson', data: WARM_DATA } }),
            [SOURCE]: {
              type: 'vector',
              tiles: [`${PROTOCOL}://{z}/{x}/{y}`],
              minzoom: 0,
              maxzoom: options.maxZoom,
            },
            [MARKER]: { type: 'geojson', data: marker() },
            [PENDING]: { type: 'geojson', data: { type: 'FeatureCollection', features: waiting } },
          },
          // The dark basemap writes its names in dark grey, which is lost on
          // the data. There the data goes on top of everything.
          layers: [
            ...(theme === 'light' ? underLabels(next.layers, ours) : [...next.layers, ...ours]),
            ...drawn,
          ],
        };
      },
    });
  };
  applyStyle(options.theme);

  // A click or a tap picks the feature under it, the topmost when there
  // are several, or nothing. A finger is wider than a pointer.
  const under = (point: { x: number; y: number }, reach: number): number | null => {
    const layers = LAYERS.filter((id) => map.getLayer(id));
    if (layers.length === 0) return null;
    const found = map.queryRenderedFeatures(
      [
        [point.x - reach, point.y - reach],
        [point.x + reach, point.y + reach],
      ],
      { layers },
    );
    // A hidden feature is still in its tile, where a query finds it.
    const id = found.find((f) => !hidden.includes(Number(f.id)))?.id;
    return id === undefined ? null : Number(id);
  };
  const coarse = matchMedia('(pointer: coarse)').matches;
  let claims: ((e: MouseEvent) => boolean) | null = null;
  map.on('click', (e) => {
    if (claims?.(e.originalEvent)) return;
    options.pick(under(e.point, coarse ? 10 : 4));
  });
  if (!coarse) {
    // The pointer says what can be picked. Asked once a frame at most.
    let asked = false;
    map.on('mousemove', (e) => {
      // A drawing tool sets the pointer itself.
      if (asked || claims) return;
      asked = true;
      requestAnimationFrame(() => {
        asked = false;
        if (!claims) map.getCanvas().style.cursor = under(e.point, 4) === null ? '' : 'pointer';
      });
    });
  }
  if (options.cover > 0) map.setPadding({ top: 0, right: 0, bottom: options.cover, left: 0 });

  // Going to a document and asking for its tiles are each a task of their
  // own, run when the page has a moment, or after 200 ms. They used to run
  // where they were asked for: the first in the task that puts a new
  // document into the panel, 12 ms of its 40 with the CPU slowed 4 times,
  // and the second in whichever frame the tiler's answer fell into.
  const jobs: (() => void)[] = [];
  let gone = false;
  const whenIdle = (run: () => void): void => {
    // Safari has no requestIdleCallback.
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 200 });
    else setTimeout(run, 0);
  };
  const next = (): void => {
    const job = jobs.shift();
    if (gone || !job) return;
    job();
    queued--;
    // A frame follows, and tells whoever waits that the map is at rest
    // again if the job moved nothing.
    map.triggerRepaint();
    if (jobs.length > 0) whenIdle(next);
  };
  const later = (job: () => void): void => {
    queued++;
    mark(false);
    if (jobs.push(job) === 1) whenIdle(next);
  };

  // Between a change to a layer's filter and the next frame, MapLibre holds
  // the layer's source back (TileManager.pause), and a refreshTiles in that
  // time is kept as "cut the tiles you have again": the new tiles are never
  // asked for. An undo that brings a point back selects it, which sets the
  // points' filter, and its tiles are asked for a moment later. Where that
  // moment was the same frame the point was missing from the map until
  // something else asked: every time in WebKit, now and then in Firefox. So
  // a refresh that comes while a filter waits for its frame waits with it.
  let filtering = false;
  let held: { revision: number; reload: boolean } | null = null;
  const ask = (revision: number, reload: boolean): void => {
    awaited = revision;
    // Before the first style is in there is no source yet, and its tiles
    // will be asked for when there is. After that the tiles on screen
    // are asked for again, and stay up until the new ones are in.
    if (reload && map.getSource(SOURCE)) map.refreshTiles(SOURCE);
  };
  const filterSet = (): void => {
    if (filtering) return;
    filtering = true;
    void map.once('render', () => {
      filtering = false;
      const wanted = held;
      held = null;
      if (gone || !wanted) return;
      queued--;
      ask(wanted.revision, wanted.reload);
      map.triggerRepaint();
    });
  };

  // The map can be used as soon as it exists. Waiting for the basemap's
  // tiles here would hold the data back on a slow connection.
  return {
    refresh(revision, reload = true) {
      later(() => {
        if (!filtering) {
          ask(revision, reload);
          return;
        }
        if (!held) queued++;
        held = { revision, reload: reload || (held?.reload ?? false) };
      });
    },
    raw: () => map,
    hide(rows, points) {
      for (const row of hidden) if (!rows.includes(row)) flag(row, 'hidden', false);
      for (const row of rows) if (!hidden.includes(row)) flag(row, 'hidden', true);
      hidden = rows;
      const filtered = points ? rows : [];
      if (String(filtered) !== String(hiddenPoints)) {
        hiddenPoints = filtered;
        const filter =
          filtered.length > 0 ? (['!', ['in', ['id'], ['literal', filtered]]] as Expression) : null;
        for (const id of ['doc-point-0', 'doc-point-1']) {
          if (!map.getLayer(id)) continue;
          map.setFilter(id, filter);
          filterSet();
        }
      }
      void map.getSource<GeoJSONSource>(MARKER)?.setData(marker());
      container.dataset.hidden = rows.join(' ');
    },
    pending(features) {
      waiting = features;
      void map.getSource<GeoJSONSource>(PENDING)?.setData({ type: 'FeatureCollection', features });
      container.dataset.pending = String(features.length);
    },
    onDrawn(listener) {
      drawnListeners.push(listener);
    },
    guard(fn) {
      claims = fn;
      if (!fn) map.getCanvas().style.cursor = '';
    },
    fit(bounds, feature = false) {
      // Room around what is fitted, and more where the drawing tools are:
      // a row or two along the top on a phone and where the map is short,
      // a column on the left elsewhere. The query is the one of
      // styles/maptools.css.
      const room = () =>
        matchMedia(
          '(max-width: 559px), (max-width: 719px) and (orientation: portrait), (max-height: 519px)',
        ).matches
          ? { top: 116, right: 32, bottom: 32, left: 32 }
          : { top: 56, right: 56, bottom: 56, left: 76 };
      // Web mercator ends at 85.05 degrees, and numbers that aren't degrees
      // at all (a projected file) must not throw here.
      const lat = (v: number): number => Math.max(-85.05, Math.min(85.05, v));
      const lng = (v: number): number => Math.max(-180, Math.min(180, v));
      const [w, s, e, n] = [lng(bounds[0]), lat(bounds[1]), lng(bounds[2]), lat(bounds[3])];
      // All of it beyond the edge of the world: there is nowhere to go.
      if (w === e && s === n && (w !== bounds[0] || s !== bounds[1])) return;
      const duration = still ? 0 : 450;
      // The map is about to move: whoever waits for it to be at rest, waits.
      mark(false);
      later(() => {
        if (w === e && s === n) {
          const zoom = Math.max(map.getZoom(), feature ? 15 : 13);
          map.easeTo({ center: [w, s], zoom, duration });
        } else {
          map.fitBounds(
            [
              [w, s],
              [e, n],
            ],
            { padding: room(), maxZoom: 18, duration },
          );
        }
      });
    },
    setTheme(theme, next) {
      colors = next;
      applyStyle(theme);
    },
    select(row, points = null) {
      flag(selectedRow, 'selected', false);
      selectedRow = row;
      selectedPoints = row === null ? null : points;
      flag(row, 'selected', true);
      void map.getSource<GeoJSONSource>(MARKER)?.setData(marker());
      if (row === null) delete container.dataset.selected;
      else container.dataset.selected = String(row);
      // For the tests: whether the selected feature's points are drawn again.
      if (selectedPoints) container.dataset.marked = selectedPoints.type;
      else delete container.dataset.marked;
    },
    project(lng, lat) {
      const p = map.project([lng, lat]);
      return [p.x, p.y];
    },
    setCover(bottom) {
      map.easeTo({
        padding: { top: 0, right: 0, bottom, left: 0 },
        duration: still ? 0 : 260,
      });
    },
    rowsAt(area) {
      const layers = LAYERS.filter((id) => map.getLayer(id));
      const found = area
        ? map.queryRenderedFeatures(area, { layers })
        : map.queryRenderedFeatures({ layers });
      return [...new Set(found.map((f) => Number(f.id)))]
        .filter((row) => !hidden.includes(row))
        .sort((a, b) => a - b);
    },
    destroy() {
      gone = true;
      unfold();
      loader = null;
      map.remove();
    },
  };
}
