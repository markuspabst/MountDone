import { Link } from 'react-router';
import { usePendingCount, useSyncStatus } from '../../app/queries.ts';
import { SyncState } from '../../app/syncEngine.ts';

export function SyncIndicator() {
  const status = useSyncStatus();
  const pending = usePendingCount();

  let label: string;
  switch (status.state) {
    case SyncState.Starting:
    case SyncState.SignedOut:
      label = 'Signed out';
      break;
    case SyncState.Syncing:
      label = 'Syncing…';
      break;
    case SyncState.Error:
      label = 'Sync error';
      break;
    case SyncState.Idle:
      label = pending > 0 ? `${pending} change(s) to sync` : 'Synced';
      break;
  }

  return (
    <Link
      to="/settings"
      className={`small ${status.state === SyncState.Error ? 'error' : 'muted'}`}
      title={status.error ?? ''}
    >
      ● {label}
    </Link>
  );
}
