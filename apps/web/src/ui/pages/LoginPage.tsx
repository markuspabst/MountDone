import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { CredentialsSchema } from '@mountdone/shared';
import { useSyncStatus } from '../../app/queries.ts';
import { syncEngine } from '../../app/services.ts';
import { AuthMode } from '../../app/syncEngine.ts';

/** The app is served by its own server, so the API lives on the same origin. */
const SERVER_URL = window.location.origin;

export function LoginPage() {
  const status = useSyncStatus();
  const [mode, setMode] = useState<AuthMode>(AuthMode.Login);
  const [username, setUsername] = useState(status.username ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(status.error);
  const [busy, setBusy] = useState(false);
  const [canRegister, setCanRegister] = useState(false);

  useEffect(() => {
    syncEngine.registrationAllowed(SERVER_URL).then(setCanRegister, (e: unknown) => {
      console.warn('Could not load server auth config', e);
    });
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const credentials = CredentialsSchema.safeParse({ username: username.trim(), password });
    if (!credentials.success) {
      setError('Username: 3–64 letters, digits, . _ -. Password: at least 8 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await syncEngine.connect(SERVER_URL, credentials.data, mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const registering = mode === AuthMode.Register;
  return (
    <div className="login">
      <form className="card stack login-card" onSubmit={(e) => void submit(e)}>
        <div className="brand">
          <img src="/icon.svg" alt="" />
          MountDone
        </div>
        <strong>{registering ? 'Create account' : 'Sign in'}</strong>
        <label className="field">
          Username
          <input
            className="input"
            autoFocus
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field">
          Password
          <input
            className="input"
            type="password"
            autoComplete={registering ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <div className="error small">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy}>
          {registering ? 'Create account' : 'Sign in'}
        </button>
        {canRegister && (
          <button
            className="btn ghost small"
            type="button"
            onClick={() => setMode(registering ? AuthMode.Login : AuthMode.Register)}
          >
            {registering ? 'I already have an account' : 'Create an account'}
          </button>
        )}
      </form>
    </div>
  );
}
