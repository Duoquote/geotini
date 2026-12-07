// The map. Everything that imports MapLibre is in this file and what it
// imports, and the app loads it with a dynamic import, so MapLibre is a chunk
// of its own that the panel never waits for.
//
// This file knows nothing about the app's state: MapView feeds it.

import {
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type LayerSpecification,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);

export type Theme = 'light' | 'dark';

export interface FeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: Record<string, unknown>; geometry: unknown }[];
}

export interface MapEngine {
  /** Replace what is drawn. */
  setData(data: FeatureCollection): void;
  /** Move the view to west, south, east, north. */
  fit(bounds: [number, number, number, number]): void;
  /** Switch the basemap and the data color. */
  setTheme(theme: Theme, color: string): void;
  /** Keep this many pixels at the bottom of the map out of the view's center. */
  setCover(bottom: number): void;
  destroy(): void;
}

// OpenFreeMap: no key, no account. The attribution comes from the styles.
const STYLES: Record<Theme, string> = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const SOURCE = 'doc';
const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

function dataLayers(color: string, halo: string): LayerSpecification[] {
  return [
    {
      id: 'doc-fill',
      type: 'fill',
      source: SOURCE,
      filter: ['==', '$type', 'Polygon'],
      paint: { 'fill-color': color, 'fill-opacity': 0.16 },
    },
    {
      id: 'doc-line',
      type: 'line',
      source: SOURCE,
      filter: ['in', '$type', 'Polygon', 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': color, 'line-width': 2 },
    },
    {
      id: 'doc-point',
      type: 'circle',
      source: SOURCE,
      filter: ['==', '$type', 'Point'],
      paint: {
        'circle-radius': 5,
        'circle-color': color,
        'circle-stroke-color': halo,
        'circle-stroke-width': 2,
      },
    },
  ];
}

export interface MapOptions {
  theme: Theme;
  color: string;
  data: FeatureCollection | null;
  cover: number;
}

/** Starts the map. Throws when the browser has no WebGL. */
export function createMap(container: HTMLElement, options: MapOptions): MapEngine {
  let data = options.data ?? EMPTY;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    // No `compact` here means the full text on a wide map and the small
    // button on a narrow one.
    attributionControl: { customAttribution: '<a href="https://maplibre.org/">MapLibre</a>' },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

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

  // Our source and layers ride along with every basemap, so a theme switch
  // doesn't have to add them again after the new style has loaded.
  const applyStyle = (theme: Theme, color: string): void => {
    map.setStyle(STYLES[theme], {
      transformStyle: (_previous, next): StyleSpecification => ({
        ...next,
        sources: { ...next.sources, [SOURCE]: { type: 'geojson', data: data as never } },
        layers: [...next.layers, ...dataLayers(color, theme === 'dark' ? '#16181d' : '#ffffff')],
      }),
    });
  };
  applyStyle(options.theme, options.color);
  if (options.cover > 0) map.setPadding({ top: 0, right: 0, bottom: options.cover, left: 0 });

  // The map can be used as soon as it exists. Waiting for the basemap's
  // tiles here would hold the data back on a slow connection.
  return {
    setData(next) {
      data = next;
      // Before the first style is in, the source doesn't exist yet;
      // transformStyle picks `data` up when it does.
      const source = map.getSource<GeoJSONSource>(SOURCE);
      if (source) void source.setData(next);
    },
    fit([w, s, e, n]) {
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
    destroy() {
      map.remove();
    },
  };
}
