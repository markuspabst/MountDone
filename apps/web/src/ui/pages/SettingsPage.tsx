import { useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { WeekStart } from '@mountdone/shared';
import type { ApiToken, CreatedApiToken } from '@mountdone/shared';
import { exportBackup, importBackup } from '../../app/backup.ts';
import { usePendingCount, useSettings, useSyncStatus } from '../../app/queries.ts';
import { store, syncEngine } from '../../app/services.ts';
import { saveSettings, Theme } from '../../app/settings.ts';
import { SyncState } from '../../app/syncEngine.ts';

export function SettingsPage() {
  const settings = useSettings();
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <h1>Settings</h1>

      <section className="card stack">
        <h2 style={{ marginTop: 0 }}>Appearance</h2>
        <div className="row">
          <label className="field">
            Theme
            <select
              className="select"
              value={settings.theme}
              onChange={(e) => void saveSettings(store, { theme: e.target.value as Theme })}
            >
              <option value={Theme.System}>System</option>
              <option value={Theme.Light}>Light</option>
              <option value={Theme.Dark}>Dark</option>
            </select>
          </label>
          <label className="field">
            Week starts on
            <select
              className="select"
              value={settings.weekStart}
              onChange={(e) =>
                void saveSettings(store, { weekStart: Number(e.target.value) as WeekStart })
              }
            >
              <option value={WeekStart.Monday}>Monday</option>
              <option value={WeekStart.Sunday}>Sunday</option>
            </select>
          </label>
        </div>
      </section>

      <AccountSection />
      <BackupSection />
    </div>
  );
}

function AccountSection() {
  const status = useSyncStatus();
  const pending = usePendingCount();

  async function signOut() {
    await syncEngine.syncNow();
    const unsynced = await syncEngine.pendingChanges();
    if (
      unsynced > 0 &&
      !confirm(`${unsynced} change(s) are not on the server yet and will be lost. Sign out anyway?`)
    ) {
      return;
    }
    await syncEngine.disconnect();
  }

  return (
    <section className="card stack">
      <h2 style={{ marginTop: 0 }}>Account</h2>
      <div>
        Signed in as <strong>{status.username}</strong>
      </div>
      <div className="small muted">
        {status.state === SyncState.Syncing
          ? 'Syncing…'
          : `Last synced: ${status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleString() : 'never'}`}
        {pending > 0 && ` · ${pending} change(s) waiting for the server`}
      </div>
      {status.error && <div className="error small">{status.error}</div>}
      <div className="row">
        <button
          className="btn"
          onClick={() => void syncEngine.syncNow()}
          disabled={status.state === SyncState.Syncing}
        >
          Sync now
        </button>
        <button className="btn" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
      <AgentTokens serverUrl={status.serverUrl ?? ''} />
    </section>
  );
}

const DEFAULT_TOKEN_NAME = 'Claude';

/** Command for Claude Code; the repository path is not known to the browser. */
function mcpCommand(serverUrl: string, token: string): string {
  return (
    `claude mcp add mountdone --scope user -e MOUNTDONE_URL=${serverUrl} ` +
    `-e MOUNTDONE_TOKEN=${token} -- node /path/to/MountDone/apps/mcp/src/main.ts`
  );
}

function AgentTokens({ serverUrl }: { serverUrl: string }) {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState(DEFAULT_TOKEN_NAME);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    try {
      setTokens(await syncEngine.listAgentTokens());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    let cancelled = false;
    syncEngine.listAgentTokens().then(
      (list) => !cancelled && setTokens(list),
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    try {
      setCreated(await syncEngine.createAgentToken(name.trim() || DEFAULT_TOKEN_NAME));
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function revoke(token: ApiToken) {
    if (!confirm(`Revoke "${token.name}"? Agents using it lose access immediately.`)) {
      return;
    }
    await syncEngine.revokeAgentToken(token.id);
    if (created?.id === token.id) {
      setCreated(null);
    }
    await reload();
  }

  return (
    <div className="stack" style={{ marginTop: 12 }}>
      <strong>Agent access (Claude via MCP)</strong>
      <p className="muted small" style={{ margin: 0 }}>
        Tokens let Claude Code or Claude Desktop read and edit your goals and tasks through this
        server. A token can sync but cannot manage tokens.
      </p>
      <form className="row" onSubmit={(e) => void create(e)}>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Token name"
          maxLength={100}
        />
        <button className="btn" type="submit">
          Create agent token
        </button>
      </form>
      {created && (
        <div className="card stack" style={{ background: 'var(--accent-soft)' }}>
          <span className="small">
            Copy now; the token is shown only once. Run in a terminal (replace the path):
          </span>
          <code style={{ overflowWrap: 'anywhere', fontSize: 12 }}>
            {mcpCommand(serverUrl, created.token)}
          </code>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                void navigator.clipboard.writeText(mcpCommand(serverUrl, created.token))
              }
            >
              Copy command
            </button>
            <button
              className="btn"
              onClick={() => void navigator.clipboard.writeText(created.token)}
            >
              Copy token only
            </button>
          </div>
        </div>
      )}
      {error && <div className="error small">{error}</div>}
      {tokens.map((t) => (
        <div key={t.id} className="row small">
          <span>{t.name}</span>
          <span className="muted">
            created {new Date(t.createdAt).toLocaleDateString()} · last used{' '}
            {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'never'}
          </span>
          <span className="spacer" />
          <button className="btn danger small" onClick={() => void revoke(t)}>
            Revoke
          </button>
        </div>
      ))}
    </div>
  );
}

function BackupSection() {
  const [message, setMessage] = useState<string | null>(null);

  async function download() {
    const json = await exportBackup(store);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `mountdone-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) {
      return;
    }
    try {
      const count = await importBackup(store, await file.text());
      setMessage(`Imported ${count} record(s). Newer local records were kept.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="card stack">
      <h2 style={{ marginTop: 0 }}>Backup</h2>
      <div className="row">
        <button className="btn" onClick={() => void download()}>
          Export JSON
        </button>
        <label className="btn">
          Import JSON
          <input
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => void upload(e)}
          />
        </label>
      </div>
      {message && <div className="small">{message}</div>}
    </section>
  );
}
