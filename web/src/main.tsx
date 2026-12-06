import { render } from '@solidjs/web';
import './pwa/register.ts';
import './ui/styles/tokens.css';
import './ui/styles/app.css';
import App from './ui/App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

render(() => <App />, root);
