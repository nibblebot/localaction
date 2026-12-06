// The connect form: shown with no token, or after the server refused one (401). Local data and
// pending changes stay on this device meanwhile.
import { createSignal, Show } from 'solid-js';

export default function Connect(props: {
  checking: boolean;
  /** A token was tried (or stored) and the server refused it. */
  rejected: boolean;
  onConnect: (token: string) => void;
}) {
  const [token, setToken] = createSignal('');
  return (
    <main class="connect">
      <form
        class="connect-card"
        onSubmit={(event) => {
          event.preventDefault();
          const value = token().trim();
          if (value !== '') props.onConnect(value);
        }}
      >
        <h1>Connect to LocalAction</h1>
        <p>
          Open the link <code>localaction serve</code> printed (it carries the token), or paste the
          token here.
        </p>
        <label class="field">
          <span>Access token</span>
          <input
            type="password"
            name="token"
            aria-label="Access token"
            autocomplete="current-password"
            required
            value={token()}
            onInput={(event) => setToken(event.currentTarget.value)}
            aria-describedby="connect-status"
          />
        </label>
        <p id="connect-status" class="connect-status" role="status">
          <Show
            when={props.checking}
            fallback={
              <Show when={props.rejected}>
                The server did not accept the token. Your data and unsynced changes are kept on this
                device.
              </Show>
            }
          >
            Checking the token…
          </Show>
        </p>
        <button type="submit" class="button primary" disabled={props.checking}>
          Connect
        </button>
      </form>
    </main>
  );
}
