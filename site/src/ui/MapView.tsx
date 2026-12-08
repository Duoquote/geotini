// The map's place in the layout. It paints a placeholder at once, loads the
// map chunk after the first frame, and then feeds the map from the store.

import { effect, useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import * as data from '../data/client.ts';
import { MAX_ZOOM } from '../map/constants.ts';
import type { MapEngine } from '../map/engine.ts';
import { requestTile, tiles, tilesRevision } from '../map/tiles.ts';
import { doc, fitRequest, focusRequest, select, selected } from '../state/store.ts';
import { timings } from '../state/timings.ts';
import { mapColors as colors, embedded, mapCover, mapEngine, theme } from '../state/ui.ts';
import { loadMapTools, mapTools } from './lazy.ts';

// The types that have points to draw, and the most positions a selected
// feature may have for the map to draw them again.
const WITH_POINTS = new Set(['Point', 'MultiPoint', 'GeometryCollection']);
const MARKED = 5000;

/** What the tests ask the map through its element. */
type Hooks = Pick<MapEngine, 'rowsAt' | 'project'> & {
  /** The document's features as GeoJSON text, whichever tab is open. */
  features(): Promise<string>;
};

export function MapView(): JSX.Element {
  const el = useRef<HTMLDivElement>(null);
  const state = useSignal<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const container = el.current;
    if (!container) return;
    let engine: MapEngine | undefined;
    let gone = false;
    const stops: (() => void)[] = [];

    const start = async (): Promise<void> => {
      try {
        const { createMap } = await import('../map/engine.ts');
        if (gone) return;
        engine = createMap(container, {
          theme: theme.peek(),
          colors: colors(),
          cover: mapCover.peek(),
          tile: requestTile,
          maxZoom: MAX_ZOOM,
          pick: (row) => select(row, 'map'),
          // An embed is in somebody's page, which scrolls: there the wheel
          // zooms the map only with Ctrl, and one finger scrolls the page.
          cooperative: embedded && self !== top,
        });
      } catch (e) {
        console.error(e);
        state.value = 'failed';
        return;
      }
      const map = engine;
      state.value = 'ready';
      mapEngine.value = map;
      // The drawing tools' buttons come with the map: they are on it. An
      // embed has none.
      if (!embedded) loadMapTools();
      map.onDrawn((revision) => {
        // For the benchmark: when the map had drawn the last edit.
        timings.drawn = [revision, performance.now()];
        if (timings.editRevision === revision && timings.editAt !== undefined) {
          timings.editDrawn ??= performance.now() - timings.editAt;
        }
      });
      const hooks = container as HTMLElement & Partial<Hooks>;
      hooks.rowsAt = (area) => map.rowsAt(area);
      hooks.project = (lng, lat) => map.project(lng, lat);
      hooks.features = () => data.text('geojson', 0, 1e9);

      let first = true;
      stops.push(
        effect(() => {
          // Runs once for a document that was there before the map, too.
          const revision = tilesRevision.value;
          if (revision > 0) map.refresh(revision, !tiles.same);
        }),
        effect(() => {
          const t = theme.value;
          // The first run would only repeat what createMap was given.
          if (!first) map.setTheme(t, colors());
        }),
        effect(() => {
          const cover = mapCover.value;
          if (!first) map.setCover(cover);
        }),
        effect(() => {
          const bounds = fitRequest.value;
          if (bounds) map.fit(bounds);
        }),
        effect(() => {
          const bounds = focusRequest.value;
          if (bounds) map.fit(bounds, true);
        }),
        effect(() => {
          const row = selected.value;
          map.select(row);
          if (row === null) return;
          // The map draws the points of the selected feature from its
          // geometry, which is asked for here. Not for one with thousands
          // of them: its bounds on the map say enough.
          void data.rows(row, row + 1).then(async ([r]) => {
            if (!r?.type || !WITH_POINTS.has(r.type) || r.positions > MARKED) return;
            const feature = (await data.feature(row)) as { geometry?: GeoJSON.Geometry } | null;
            if (feature?.geometry && selected.peek() === row) map.select(row, feature.geometry);
          });
        }),
      );
      first = false;
    };

    // After the first frame: the panel is painted and takes input before
    // the map's code is even requested.
    const frame = requestAnimationFrame(() => {
      setTimeout(() => void start(), 0);
    });

    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      for (const stop of stops) stop();
      mapEngine.value = null;
      engine?.destroy();
    };
  }, []);

  // The tiler is still cutting the document that the panel already shows.
  const d = doc.value;
  const drawing = state.value === 'ready' && d !== null && tilesRevision.value < d.revision;
  const Tools = mapTools.value;

  return (
    <main class="mapview" aria-label="Map" data-state={state.value} data-revision={d?.revision}>
      <div class="mapview__canvas" ref={el} />
      {state.value !== 'ready' && (
        <p class="mapview__state" role="status">
          {state.value === 'loading'
            ? 'Loading the map'
            : "The map couldn't start. It needs WebGL and a connection. The panel works without it."}
        </p>
      )}
      {Tools && state.value === 'ready' && <Tools.MapTools />}
      {drawing && (
        <p class="mapview__busy" role="status">
          Drawing
        </p>
      )}
    </main>
  );
}
