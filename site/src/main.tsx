import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
// Starts the request for the codec chunk; nothing here waits for it.
import './codec/load.ts';
import { render } from 'preact';
import { App } from './ui/App.tsx';

const root = document.getElementById('app');
if (root) render(<App />, root);
