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
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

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
   * container's `data-drawn` once the map has drawn it.
   */
  refresh(revision: number): void;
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
const PROTOCOL = 'geotini-doc';
// The points of a tile are in one of two layers, by its zoom: see pointRadius.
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

// A point's density class, from the tiler: twice the binary logarithm of
// the points per 16 by 16 px around it. 0 is a point on its own, and 12 is
// one in every 2 by 2 px, which is every point a thinned tile keeps.
const DENSITY: Expression = ['coalesce', ['get', 'd'], 0];
const ALONE = 1;
const PACKED = 12;

/** A number that goes from `alone` for a lone point to `packed` for packed ones. */
const byDensity = (alone: number, packed: number): Expression =>
  alone === packed
    ? ['literal', alone]
    : ['interpolate', ['linear'], DENSITY, ALONE, alone, PACKED, packed];

// The radius of a lone point: the size a finger can find once zoomed in.
const lone = (zoom: number): number =>
  zoom <= 5 ? 3 : zoom <= 9 ? 3 + (zoom - 5) / 8 : zoom >= 13 ? 5 : 3.5 + ((zoom - 9) * 3) / 8;

// A thinned tile keeps one point per 2 by 2 px, and it is drawn up to twice
// its size before the tiles of the next zoom take over: its points are 2 px
// apart at its own zoom and 4 px apart at the end. Packed points are sized
// by that, so a dense patch stays covered and doesn't pulse on the way in.
// From THIN_ZOOM on a tile has every point, and they are all full size.
const PACKED_RADIUS = 1.05;
const THIN_ZOOM = 16;
const MAX_MAP_ZOOM = 24;

// MapLibre works a size that depends on both the zoom and the feature out
// at the tile's own zoom and at the next one, and draws what is between.
// A tile of zoom 4 wants its packed points small at 4 and twice that at 5,
// and a tile of zoom 5 wants them small at 5: one expression can't say
// both. So the tiler puts the points of even and odd zooms in two layers,
// and `odd` says which of them this is the size for.
function pointRadius(odd: boolean): Expression {
  const stops: (number | Expression)[] = [];
  for (let zoom = 0; zoom <= MAX_MAP_ZOOM; zoom++) {
    const own = (zoom % 2 === 1) === odd;
    const packed = zoom >= THIN_ZOOM ? lone(zoom) : own ? PACKED_RADIUS : 2 * PACKED_RADIUS;
    // The last thinned tile, at the zoom where the next one has every point.
    const end = zoom === THIN_ZOOM && !own ? 2 * PACKED_RADIUS : packed;
    stops.push(zoom, byDensity(lone(zoom), end));
  }
  return ['interpolate', ['linear'], ['zoom'], ...stops] as Expression;
}

// How much of its color a point has. Lone points are solid. Packed points
// cover the ground between them, so there the opacity is what carries the
// density: 60% of the color where a thinned tile has kept every point it
// can, down from 95% for a point on its own, and up again to 95% where
// there are many times more points than that. The radius shrinks faster
// than the opacity falls, so the ink on a patch of the map only ever
// grows with the points on it.
const THINNED_OPACITY: Expression = [
  'interpolate',
  ['linear'],
  DENSITY,
  ALONE,
  0.95,
  6,
  0.7,
  10,
  0.6,
  PACKED,
  0.6,
  16,
  0.66,
  20,
  0.8,
  24,
  0.95,
];
// With every point drawn, points on top of each other add up by themselves.
const FULL_OPACITY: Expression = ['interpolate', ['linear'], DENSITY, ALONE, 0.95, 16, 0.5];

// The layers of the tiler: lines and polygons in `shape`, points in `point0`
// and `point1`.
function dataLayers(colors: Colors): LayerSpecification[] {
  const { data, selected, halo } = colors;
  // The ring around a point: none zoomed out or among many, where a
  // hundred thousand rings were a field of ring with no point showing.
  const ring = (width: number): Expression => byDensity(width, 0);
  return [
    {
      id: 'doc-fill',
      type: 'fill',
      source: SOURCE,
      'source-layer': 'shape',
      filter: ['==', '$type', 'Polygon'],
      paint: { 'fill-color': data, 'fill-opacity': ['case', SELECTED, 0.4, 0.16] },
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
      },
    },
    ...[0, 1].map((odd): LayerSpecification => ({
      id: `doc-point-${odd}`,
      type: 'circle',
      source: SOURCE,
      'source-layer': `point${odd}`,
      filter: ['==', '$type', 'Point'],
      paint: {
        'circle-radius': pointRadius(odd === 1),
        'circle-color': data,
        // Nothing here asks whether the point is selected. With that in
        // the paint, the frame that first showed a million points was 35 ms
        // of the main thread on desktop and 45 to 54 ms with the CPU slowed
        // 4 times, and it is 11 to 38 ms without. The selected point is
        // drawn by the layer after this one.
        'circle-opacity': ['step', ['zoom'], THINNED_OPACITY, THIN_ZOOM, FULL_OPACITY],
        'circle-stroke-color': halo,
        'circle-stroke-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          7,
          ring(0),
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
  map.on('idle', () => mark(true));
  map.on('movestart', () => mark(false));
  map.on('dataloading', () => mark(false));

  // The revision asked for with refresh(), until a frame has been drawn
  // with all of its tiles in.
  let awaited = 0;
  map.on('render', () => {
    if (awaited === 0 || !map.getSource(SOURCE) || !map.isSourceLoaded(SOURCE)) return;
    container.dataset.drawn = String(awaited);
    awaited = 0;
  });

  // The selection: a row, and its geometry when it has points. Lines and
  // polygons are told through feature state, and points are drawn again
  // from a source of their own.
  let selectedRow: number | null = null;
  let selectedPoints: GeoJSON.Geometry | null = null;
  const marker = (): GeoJSON.FeatureCollection => ({
    type: 'FeatureCollection',
    features: selectedPoints ? [{ type: 'Feature', properties: {}, geometry: selectedPoints }] : [],
  });
  const flag = (row: number | null, on: boolean): void => {
    if (row === null || !map.getSource(SOURCE)) return;
    const feature = { source: SOURCE, sourceLayer: STATE_LAYER, id: row };
    if (on) map.setFeatureState(feature, { selected: true });
    else map.removeFeatureState(feature);
  };

  // Our source and layers ride along with every basemap, so a theme switch
  // doesn't have to add them again after the new style has loaded.
  const applyStyle = (theme: Theme, colors: Colors): void => {
    // A new style starts without the states of the old one's features.
    void map.once('style.load', () => flag(selectedRow, true));
    map.setStyle(STYLES[theme], {
      transformStyle: (_previous, next): StyleSpecification => ({
        ...next,
        sources: {
          ...next.sources,
          [SOURCE]: {
            type: 'vector',
            tiles: [`${PROTOCOL}://{z}/{x}/{y}`],
            minzoom: 0,
            maxzoom: options.maxZoom,
          },
          [MARKER]: { type: 'geojson', data: marker() },
        },
        // The dark basemap writes its names in dark grey, which is lost on the
        // data. There the data goes on top of everything.
        layers:
          theme === 'light'
            ? underLabels(next.layers, dataLayers(colors))
            : [...next.layers, ...dataLayers(colors)],
      }),
    });
  };
  applyStyle(options.theme, options.colors);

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
    const id = found[0]?.id;
    return id === undefined ? null : Number(id);
  };
  const coarse = matchMedia('(pointer: coarse)').matches;
  map.on('click', (e) => options.pick(under(e.point, coarse ? 10 : 4)));
  if (!coarse) {
    // The pointer says what can be picked. Asked once a frame at most.
    let asked = false;
    map.on('mousemove', (e) => {
      if (asked) return;
      asked = true;
      requestAnimationFrame(() => {
        asked = false;
        map.getCanvas().style.cursor = under(e.point, 4) === null ? '' : 'pointer';
      });
    });
  }
  if (options.cover > 0) map.setPadding({ top: 0, right: 0, bottom: options.cover, left: 0 });

  // The map can be used as soon as it exists. Waiting for the basemap's
  // tiles here would hold the data back on a slow connection.
  return {
    refresh(revision) {
      awaited = revision;
      // Before the first style is in there is no source yet, and its tiles
      // will be asked for when there is. After that the tiles on screen
      // are asked for again, and stay up until the new ones are in.
      if (map.getSource(SOURCE)) map.refreshTiles(SOURCE);
      map.triggerRepaint();
    },
    fit(bounds, feature = false) {
      // Web mercator ends at 85.05 degrees, and numbers that aren't degrees
      // at all (a projected file) must not throw here.
      const lat = (v: number): number => Math.max(-85.05, Math.min(85.05, v));
      const lng = (v: number): number => Math.max(-180, Math.min(180, v));
      const [w, s, e, n] = [lng(bounds[0]), lat(bounds[1]), lng(bounds[2]), lat(bounds[3])];
      // All of it beyond the edge of the world: there is nowhere to go.
      if (w === e && s === n && (w !== bounds[0] || s !== bounds[1])) return;
      const duration = still ? 0 : 450;
      if (w === e && s === n) {
        map.easeTo({ center: [w, s], zoom: Math.max(map.getZoom(), feature ? 15 : 13), duration });
        return;
      }
      map.fitBounds(
        [
          [w, s],
          [e, n],
        ],
        { padding: 56, maxZoom: 18, duration },
      );
    },
    setTheme(theme, colors) {
      applyStyle(theme, colors);
    },
    select(row, points = null) {
      flag(selectedRow, false);
      selectedRow = row;
      selectedPoints = row === null ? null : points;
      flag(row, true);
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
      return [...new Set(found.map((f) => Number(f.id)))].sort((a, b) => a - b);
    },
    destroy() {
      unfold();
      loader = null;
      map.remove();
    },
  };
}
