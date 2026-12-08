import type { JSX } from 'preact';
import { embedded } from '../state/ui.ts';
import { Bar } from './Bar.tsx';
import { Drop } from './Drop.tsx';
import { embed, share } from './lazy.ts';
import { MapView } from './MapView.tsx';
import { Panel } from './Panel.tsx';

// The order here is the reading order: the bar, the panel, then the map.
// app.css places them for each screen size. An embedded page is the map
// and a strip under it, with nothing to edit with.
export function App(): JSX.Element {
  const Embed = embed.value;
  const Share = share.value;
  return embedded ? (
    <div class="app app--embed">
      <MapView />
      {Embed && <Embed.Embed />}
    </div>
  ) : (
    <div class="app">
      <Bar />
      <Panel />
      <MapView />
      <Drop />
      {Share && <Share.Share />}
    </div>
  );
}
