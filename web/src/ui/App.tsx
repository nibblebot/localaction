// Boot: take the token (a `#token=` fragment once, else local storage), start the sync engine, and
// show the shell — or the connect form while the server refuses the token (contract §5 "Auth").
// The engine keeps its store and outbox across a 401, so nothing typed is lost.
import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { SyncEngine } from '../sync/index.ts';
import { AppContext, createApp } from './app.ts';
import Connect from './Connect.tsx';
import { fragmentToken } from './router.ts';
import Shell from './Shell.tsx';
import { isMacPlatform } from './shortcuts.ts';

const TOKEN_KEY = 'localaction.token';

/** Reads the token: from the URL fragment (stored, then stripped from the address) or storage. */
function takeToken(): string | null {
  const fromHash = fragmentToken(location.hash);
  if (fromHash !== null) {
    localStorage.setItem(TOKEN_KEY, fromHash);
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    return fromHash;
  }
  return localStorage.getItem(TOKEN_KEY);
}

export default function App() {
  const token = takeToken();
  const engine = new SyncEngine({ token, onReloadRequired: () => location.reload() });
  const app = createApp({ engine, mac: isMacPlatform(navigator.platform) });
  // A token typed into the connect form keeps the form up until the server answers.
  const [checking, setChecking] = createSignal(false);
  const [hadToken, setHadToken] = createSignal(token !== null);
  createEffect(
    () => app.status.phase,
    (phase) => {
      if (phase !== 'connecting') setChecking(false);
    },
  );
  onSettled(() => () => void engine.close());

  const connect = (next: string): void => {
    localStorage.setItem(TOKEN_KEY, next);
    setHadToken(true);
    setChecking(true);
    engine.setToken(next);
  };

  return (
    <AppContext value={app}>
      <Show
        when={app.status.phase !== 'unauthorized' && !checking()}
        fallback={<Connect checking={checking()} rejected={hadToken()} onConnect={connect} />}
      >
        <Shell />
      </Show>
    </AppContext>
  );
}
