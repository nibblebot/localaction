// Informational dialogs: the shortcut help sheet and the sync status (rejected commands, storage).
import { For, Show, useContext } from 'solid-js';
import type { Command } from '../contract.ts';
import { AppContext } from './app.ts';
import Dialog, { DialogHeader } from './Dialog.tsx';
import { timestampLabel } from './format.ts';
import { comboKeys, SHORTCUTS, type ShortcutGroup } from './shortcuts.ts';
import { syncWords } from './SyncBadge.tsx';

const GROUPS: readonly ShortcutGroup[] = ['General', 'Create', 'Outline', 'Edit'];

export function HelpSheet() {
  const app = useContext(AppContext);
  return (
    <Dialog label="Keyboard shortcuts" class="sheet help" onClose={() => app.closeDialog()}>
      <DialogHeader title="Keyboard shortcuts" onClose={() => app.closeDialog()} />
      <p class="muted">
        Row keys work on the focused row (Up and Down move between rows, Escape leaves the outline),
        or on the open area, project, task, or person when no row has focus. None of them fire while
        you type in a field.
      </p>
      <div class="dialog-actions-start">
        <button type="button" class="button" onClick={() => app.openDialog({ type: 'guide' })}>
          Getting started
        </button>
      </div>
      <div class="help-groups">
        <For each={GROUPS}>
          {(group) => (
            <section>
              <h3>{group}</h3>
              <dl class="help-list">
                <For each={SHORTCUTS.filter((s) => s.group === group)}>
                  {(shortcut) => (
                    <div class="help-row">
                      <dt>
                        <For each={shortcut.keys}>
                          {(combo, i) => (
                            <>
                              <Show when={i() > 0}>
                                <span class="muted"> or </span>
                              </Show>
                              <span class="keys">
                                <For each={comboKeys(combo, app.mac)}>
                                  {(cap) => <kbd>{cap}</kbd>}
                                </For>
                              </span>
                            </>
                          )}
                        </For>
                      </dt>
                      <dd>{shortcut.label}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </section>
          )}
        </For>
      </div>
    </Dialog>
  );
}

function describeCommand(command: Command): string {
  const what = `${command.table}/${command.id}`;
  switch (command.op) {
    case 'put':
      return `Create ${what}`;
    case 'patch':
      return `Change ${Object.keys(command.values).join(', ')} of ${what}`;
    case 'move':
      return `Move ${what}`;
    case 'delete':
      return `Delete ${what}`;
    case 'restore':
      return `Restore ${what}`;
  }
}

const PHASE_HELP = {
  connecting: 'Connecting to the server. Changes are kept on this device meanwhile.',
  live: 'Connected. Changes sync as you make them.',
  offline: 'Offline. Changes are kept on this device and sync when you reconnect.',
  unauthorized: 'The server needs a valid token.',
  server_outdated:
    'The server runs an older version than this app. Sync is paused; your changes are kept.',
} as const;

export function SyncDialog() {
  const app = useContext(AppContext);
  const status = app.status;
  return (
    <Dialog label="Sync status" class="sheet" onClose={() => app.closeDialog()}>
      <DialogHeader title={syncWords(status)} onClose={() => app.closeDialog()} />
      <p>{PHASE_HELP[status.phase]}</p>
      <dl class="facts">
        <div>
          <dt>Waiting to sync</dt>
          <dd>{status.pendingCount === 0 ? 'Nothing' : `${status.pendingCount} changes`}</dd>
        </div>
        <div>
          <dt>Storage on this device</dt>
          <dd>
            {status.persisted === true
              ? 'Persistent: the browser keeps it'
              : status.persisted === false
                ? 'Best effort: the browser may clear it when space runs low'
                : 'Unknown'}
          </dd>
        </div>
      </dl>
      <section aria-labelledby="rejected-heading">
        <h3 id="rejected-heading">Rejected changes</h3>
        <Show
          when={status.rejected.length > 0}
          fallback={<p class="muted">None. The server accepted everything sent so far.</p>}
        >
          <ul class="rejected-list">
            <For each={status.rejected} keyed={(r) => r.client_seq}>
              {(entry) => (
                <li class="rejected">
                  <p class="rejected-what">{describeCommand(entry().command)}</p>
                  <p class="muted">
                    {entry().error.code}: {entry().error.message} ·{' '}
                    {timestampLabel(entry().issued_at)}
                  </p>
                  <div class="rejected-actions">
                    <button
                      type="button"
                      class="button small"
                      onClick={() => void app.engine.retry(entry().client_seq)}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      class="button small"
                      onClick={() => void app.engine.discard(entry().client_seq)}
                    >
                      Discard
                    </button>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </Dialog>
  );
}
