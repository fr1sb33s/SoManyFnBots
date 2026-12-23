import { useState, type FormEvent, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { checkPocKey, friendlyError, getPocKey, isCloudPocMode, setPocKey } from '../lib/api';

/**
 * Temporary gate for the AWS POC build (VITE_CLOUD_MODE=poc). The static site
 * must never contain the shared POC key; the user enters it once and it is
 * kept in this browser's localStorage. Local mode renders children directly.
 */
export function PocKeyGate({ children }: { children: ReactNode }) {
  const [unlocked, setUnlocked] = useState(() => !isCloudPocMode || Boolean(getPocKey()));
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (unlocked) return <>{children}</>;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = key.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const valid = await checkPocKey(trimmed);
      if (!valid) {
        setError('That access key was not accepted. Check the key and try again.');
        return;
      }
      setPocKey(trimmed);
      setUnlocked(true);
    } catch (submitError) {
      setError(friendlyError(submitError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="poc-gate">
      <form className="poc-gate-card" onSubmit={handleSubmit}>
        <div className="poc-gate-icon" aria-hidden="true">
          <ShieldCheck size={26} />
        </div>
        <h1>Enter your access key</h1>
        <p>
          This cloud preview of So Many Fn Bots is protected by a temporary access key. It is stored only in this
          browser and sent with API requests.
        </p>
        <label className="poc-gate-label" htmlFor="poc-key">
          Access key
        </label>
        <input
          id="poc-key"
          className="poc-gate-input"
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          autoComplete="off"
          autoFocus
          placeholder="x-smfb-poc-key"
        />
        {error && (
          <p className="poc-gate-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy || !key.trim()}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </main>
  );
}
