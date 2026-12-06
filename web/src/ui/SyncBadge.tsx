// The sync badge: the engine's phase in plain words plus the pending count; it opens the sync
// dialog (rejected commands, storage persistence).
import { useContext } from 'solid-js';
import type { SyncStatus } from '../sync/index.ts';
import { AppContext } from './app.ts';

/** The badge's words for the engine's state. */
export function syncWords(status: Pick<SyncStatus, 'phase' | 'pendingCount' | 'rejected'>): string {
  const phase = {
    connecting: 'Connecting',
    live: status.pendingCount > 0 ? 'Syncing' : 'Synced',
    offline: 'Offline',
    unauthorized: 'Not connected',
    server_outdated: 'Server out of date',
  }[status.phase];
  const parts = [phase];
  if (status.pendingCount > 0) parts.push(`${status.pendingCount} pending`);
  if (status.rejected.length > 0) parts.push(`${status.rejected.length} rejected`);
  return parts.join(' · ');
}

export default function SyncBadge() {
  const app = useContext(AppContext);
  return (
    <button
      type="button"
      class={[
        'sync-badge',
        `sync-${app.status.phase}`,
        { attention: app.status.rejected.length > 0 },
      ]}
      aria-haspopup="dialog"
      onClick={() => app.openDialog({ type: 'sync' })}
    >
      <span class="sync-dot" aria-hidden="true" />
      <span class="sync-words">{syncWords(app.status)}</span>
    </button>
  );
}
