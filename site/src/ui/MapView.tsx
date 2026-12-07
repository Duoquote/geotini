// The map's place in the layout. It paints a placeholder at once, loads the
// map chunk after the first frame, and then feeds the map from the store.

import { effect, useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import * as data from '../data/client.ts';
import { MAX_ZOOM } from '../map/constants.ts';
import type { Colors, MapEngine } from '../map/engine.ts';
import { requestTile, tilesRevision } from '../map/tiles.ts';
import { doc, fitRequest, focusRequest, select, selected } from '../state/store.ts';
import { mapCover, theme } from '../state/ui.ts';

// The colors of the data on the map are the theme's, read from the tokens
// so there is one place to change them.
function colors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string): string => style.getPropertyValue(name).trim();
  return { data: token('--data'), selected: token('--data-selected'), halo: token('--bg') };
}

// The types that have points to draw, and the most positions a selected
// feature may have for the map to draw them again.
const WITH_POINTS = new Set(['Point', 'MultiPoint', 'GeometryCollection']);
const MARKED = 5000;

/** What the tests ask the map through its element. */
type Hooks = Pick<MapEngine, 'rowsAt' | 'project'>;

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
        });
      } catch (e) {
        console.error(e);
        state.value = 'failed';
        return;
      }
      const map = engine;
      state.value = 'ready';
      const hooks = container as HTMLElement & Partial<Hooks>;
      hooks.rowsAt = (area) => map.rowsAt(area);
      hooks.project = (lng, lat) => map.project(lng, lat);

      let first = true;
      stops.push(
        effect(() => {
          // Runs once for a document that was there before the map, too.
          const revision = tilesRevision.value;
          if (revision > 0) map.refresh(revision);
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
      engine?.destroy();
    };
  }, []);

  // The tiler is still cutting the document that the panel already shows.
  const d = doc.value;
  const drawing = state.value === 'ready' && d !== null && tilesRevision.value < d.revision;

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
      {drawing && (
        <p class="mapview__busy" role="status">
          Drawing
        </p>
      )}
    </main>
  );
}
