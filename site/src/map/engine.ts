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

export interface MapEngine {
  /**
   * The tiler has a new document: draw it. `revision` is written to the
   * container's `data-drawn` once the map has drawn it.
   */
  refresh(revision: number): void;
  /** Move the view to west, south, east, north. */
  fit(bounds: [number, number, number, number]): void;
  /** Switch the basemap and the data color. */
  setTheme(theme: Theme, color: string): void;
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
const PROTOCOL = 'geotini-doc';
const LAYERS = ['doc-fill', 'doc-line', 'doc-point'];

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

// The tiler's two layers: lines and polygons in `shape`, points in `point`.
function dataLayers(color: string, halo: string): LayerSpecification[] {
  return [
    {
      id: 'doc-fill',
      type: 'fill',
      source: SOURCE,
      'source-layer': 'shape',
      filter: ['==', '$type', 'Polygon'],
      paint: { 'fill-color': color, 'fill-opacity': 0.16 },
    },
    {
      id: 'doc-line',
      type: 'line',
      source: SOURCE,
      'source-layer': 'shape',
      filter: ['in', '$type', 'Polygon', 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': color, 'line-width': 2 },
    },
    {
      id: 'doc-point',
      type: 'circle',
      source: SOURCE,
      'source-layer': 'point',
      filter: ['==', '$type', 'Point'],
      // Zoomed out, a point is small and has no halo: a hundred thousand
      // of them with halos were a field of halo with no point showing.
      // Zoomed in, it is the size a finger can find, with a halo that
      // sets it off from the streets under it.
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.5, 9, 3.5, 13, 5],
        'circle-color': color,
        'circle-stroke-color': halo,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 7, 0, 10, 1, 13, 2],
      },
    },
  ];
}

export interface MapOptions {
  theme: Theme;
  color: string;
  cover: number;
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

  // Our source and layers ride along with every basemap, so a theme switch
  // doesn't have to add them again after the new style has loaded.
  const applyStyle = (theme: Theme, color: string): void => {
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
        },
        layers: [...next.layers, ...dataLayers(color, theme === 'dark' ? '#16181d' : '#ffffff')],
      }),
    });
  };
  applyStyle(options.theme, options.color);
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
    fit(bounds) {
      // Web mercator ends at 85.05 degrees, and numbers that aren't degrees
      // at all (a projected file) must not throw here.
      const lat = (v: number): number => Math.max(-85.05, Math.min(85.05, v));
      const lng = (v: number): number => Math.max(-180, Math.min(180, v));
      const [w, s, e, n] = [lng(bounds[0]), lat(bounds[1]), lng(bounds[2]), lat(bounds[3])];
      // All of it beyond the edge of the world: there is nowhere to go.
      if (w === e && s === n && (w !== bounds[0] || s !== bounds[1])) return;
      const duration = still ? 0 : 450;
      if (w === e && s === n) {
        map.easeTo({ center: [w, s], zoom: Math.max(map.getZoom(), 13), duration });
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
    setTheme(theme, color) {
      applyStyle(theme, color);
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
