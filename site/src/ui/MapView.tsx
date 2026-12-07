// The map's place in the layout. It paints a placeholder at once, loads the
// map chunk after the first frame, and then feeds the map from the store.

import { effect, useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { FeatureCollection, MapEngine } from '../map/engine.ts';
import { doc, fitRequest, type Doc } from '../state/store.ts';
import { mapCover, theme } from '../state/ui.ts';

function toCollection(d: Doc | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (d?.geometries ?? []).map((geometry) => ({
      type: 'Feature',
      properties: {},
      geometry,
    })),
  };
}

// The data on the map has the accent color of the theme, read from the
// tokens so there is one place to change it.
const accent = (): string =>
  getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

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
          color: accent(),
          data: toCollection(doc.peek()),
          cover: mapCover.peek(),
        });
      } catch (e) {
        console.error(e);
        state.value = 'failed';
        return;
      }
      const map = engine;
      state.value = 'ready';

      let first = true;
      stops.push(
        effect(() => {
          map.setData(toCollection(doc.value));
        }),
        effect(() => {
          const t = theme.value;
          // The first run would only repeat what createMap was given.
          if (!first) map.setTheme(t, accent());
        }),
        effect(() => {
          const cover = mapCover.value;
          if (!first) map.setCover(cover);
        }),
        effect(() => {
          // Runs for a document that was there before the map, too.
          const bounds = fitRequest.value;
          if (bounds) map.fit(bounds);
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

  return (
    <main class="mapview" aria-label="Map" data-state={state.value}>
      <div class="mapview__canvas" ref={el} />
      {state.value !== 'ready' && (
        <p class="mapview__state" role="status">
          {state.value === 'loading'
            ? 'Loading the map'
            : "The map couldn't start. It needs WebGL and a connection. The panel works without it."}
        </p>
      )}
    </main>
  );
}
