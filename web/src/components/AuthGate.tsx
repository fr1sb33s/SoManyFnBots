import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogIn } from 'lucide-react';
import {
  AUTH_CHANGED_EVENT,
  completeGoogleLogin,
  getAccessToken,
  hasStoredTokens,
  startGoogleLogin,
} from '../lib/cognitoAuth';
import { friendlyError } from '../lib/api';
import { loadRuntimeConfig, type RuntimeConfig } from '../lib/runtimeConfig';

/**
 * Cognito Google sign-in gate for cloud deployments. Local deployments load
 * authMode=local from /api/config and render the app directly with no login.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [authed, setAuthed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const loaded = await loadRuntimeConfig();
      if (!active) return;
      setConfig(loaded);
      if (loaded.authMode !== 'cognito') {
        setAuthed(true);
        return;
      }

      if (window.location.pathname === '/auth/callback') {
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code');
        const state = params.get('state');
        const oauthError = params.get('error_description') ?? params.get('error');
        if (oauthError) {
          setError(oauthError);
          setAuthed(false);
          return;
        }
        if (!code || !state) {
          setError('Google sign-in did not return a code. Please try again.');
          setAuthed(false);
          return;
        }
        try {
          const returnTo = await completeGoogleLogin(code, state);
          if (!active) return;
          setAuthed(true);
          setError(null);
          navigate(returnTo, { replace: true });
        } catch (callbackError) {
          if (!active) return;
          setError(friendlyError(callbackError));
          setAuthed(false);
        }
        return;
      }

      const token = await getAccessToken();
      if (!active) return;
      setAuthed(Boolean(token));
    })().catch((loadError: unknown) => {
      if (!active) return;
      setError(friendlyError(loadError));
      setAuthed(false);
    });
    return () => {
      active = false;
    };
  }, [navigate]);

  useEffect(() => {
    if (!config || config.authMode !== 'cognito') return;
    const onAuthChanged = () => {
      setAuthed(hasStoredTokens());
    };
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
  }, [config]);

  if (!config) {
    return (
      <main className="auth-gate">
        <div className="auth-gate-card">
          <p>Loading…</p>
        </div>
      </main>
    );
  }

  if (config.authMode !== 'cognito') return <>{children}</>;

  if (!authed) {
    async function handleLogin() {
      setBusy(true);
      setError(null);
      try {
        await startGoogleLogin();
      } catch (loginError) {
        setError(friendlyError(loginError));
        setBusy(false);
      }
    }

    return (
      <main className="auth-gate">
        <div className="auth-gate-card">
          <div className="auth-gate-icon" aria-hidden="true">
            <LogIn size={24} />
          </div>
          <h1>Sign in to So Many Fn Bots</h1>
          <p>Use your Google account to access your match library. Your data is private to your account.</p>
          {error && (
            <p className="auth-gate-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn btn-primary" onClick={() => void handleLogin()} disabled={busy}>
            {busy ? 'Redirecting to Google…' : 'Continue with Google'}
          </button>
        </div>
      </main>
    );
  }

  return <>{children}</>;
}
