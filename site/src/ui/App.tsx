import type { JSX } from 'preact';
import { Bar } from './Bar.tsx';
import { Drop } from './Drop.tsx';
import { MapView } from './MapView.tsx';
import { Panel } from './Panel.tsx';

// The order here is the reading order: the bar, the panel, then the map.
// app.css places them for each screen size.
export function App(): JSX.Element {
  return (
    <div class="app">
      <Bar />
      <Panel />
      <MapView />
      <Drop />
    </div>
  );
}
