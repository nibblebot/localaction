// The single live-region toast: what the last action did, with Undo while it is the newest entry
// on the undo stack, and — once per shortcut — a tip naming the keys for what was just clicked.
import { For, Show, useContext } from 'solid-js';
import { AppContext } from './app.ts';
import Icon from './Icon.tsx';
import { comboKeys, shortcutById } from './shortcuts.ts';

export default function Toast() {
  const app = useContext(AppContext);
  return (
    <div class="toast-region" role="status" aria-live="polite">
      <Show when={app.toast()}>
        {(toast) => (
          <div class={['toast', { 'has-tip': toast().tip !== undefined }]}>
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
            <Show when={toast().tip}>
              {(tip) => (
                <p class="toast-tip">
                  Tip: press{' '}
                  <span class="keys">
                    <For each={comboKeys(shortcutById(tip()).keys[0]!, app.mac)}>
                      {(cap) => <kbd>{cap}</kbd>}
                    </For>
                  </span>{' '}
                  {shortcutById(tip()).scope === 'global' ? 'from anywhere' : 'on a focused row'}
                </p>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
