import { render } from '@solidjs/web';
import './pwa/register.ts';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

render(
  () => (
    <main>
      <h1>LocalAction</h1>
      <p>The rewrite is under construction.</p>
    </main>
  ),
  root,
);
