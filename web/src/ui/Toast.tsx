// The single live-region toast: what the last action did, with Undo while it is the newest entry
// on the undo stack.
import { Show, useContext } from 'solid-js';
import { AppContext } from './app.ts';
import Icon from './Icon.tsx';

export default function Toast() {
  const app = useContext(AppContext);
  return (
    <div class="toast-region" role="status" aria-live="polite">
      <Show when={app.toast()}>
        {(toast) => (
          <div class="toast">
            <span class="toast-message">{toast().message}</span>
            <Show when={toast().undoable && app.canUndo()}>
              <button
                type="button"
                class="toast-undo"
                onClick={() => {
                  app.undo();
                }}
              >
                Undo
              </button>
            </Show>
            <button
              type="button"
              class="icon-button"
              aria-label="Dismiss"
              onClick={() => app.dismissToast()}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
