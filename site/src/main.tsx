import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
// Starts the data worker, which has the codec; nothing here waits for it.
import './data/client.ts';
import { render } from 'preact';
import { App } from './ui/App.tsx';

const root = document.getElementById('app');
if (root) render(<App />, root);
