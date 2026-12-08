import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
// Starts the data worker, which has the codec; nothing here waits for it.
import './data/client.ts';
import { render } from 'preact';
import { bounds } from './data/client.ts';
import { App } from './ui/App.tsx';
import { embedded } from './state/ui.ts';
import { loadEmbed, loadTools, loadUrl } from './ui/lazy.ts';

const root = document.getElementById('app');
if (root) render(<App />, root);

// A link names a document in its fragment: what opens it comes now.
if (location.hash.length > 1) loadUrl();
if (embedded) loadEmbed();

// The first text in the monospace font costs a phone's main thread about
// 10 ms of font lookup at 4 times slowdown. Paid here, when the page first
// has nothing to do, it isn't paid in the frame that shows a new document.
const warm = (): void => {
  const span = document.createElement('span');
  span.className = 'sr-only';
  span.setAttribute('aria-hidden', 'true');
  span.style.cssText = 'top: 0; left: 0; font-family: var(--font-mono)';
  span.textContent = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  document.body.append(span);
  // The tools of the geotini tab come next, so that they are here before
  // a document asks for them. Not before the data worker has answered,
  // though: on a slow connection the two would share the line, and a string
  // typed at once would wait for both. The question itself means nothing.
  if (!embedded) void bounds(0).then(loadTools);
};
// Safari has no requestIdleCallback.
if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 2000 });
else setTimeout(warm, 500);
