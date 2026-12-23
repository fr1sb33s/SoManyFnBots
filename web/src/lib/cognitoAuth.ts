import { getRuntimeConfig, type RuntimeCognitoConfig } from './runtimeConfig';

export const AUTH_CHANGED_EVENT = 'smfb:auth-changed';

const TOKENS_KEY = 'smfb:auth-tokens';
const STATE_KEY = 'smfb:auth-state';
const VERIFIER_KEY = 'smfb:auth-verifier';
const RETURN_KEY = 'smfb:auth-return';

interface StoredTokens {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

function cognitoConfig(): RuntimeCognitoConfig | null {
  const config = getRuntimeConfig();
  return config.authMode === 'cognito' && config.cognito ? config.cognito : null;
}

function baseUrl(domain: string): string {
  return domain.replace(/\/+$/, '');
}

function redirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

function randomUrlSafe(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

function readTokens(): StoredTokens | null {
  try {
    const raw = window.localStorage.getItem(TOKENS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    if (typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      idToken: typeof parsed.idToken === 'string' ? parsed.idToken : '',
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
    };
  } catch {
    return null;
  }
}

function notifyAuthChanged(): void {
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

function writeTokens(tokens: StoredTokens): void {
  try {
    window.localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // Ignore storage failures.
  }
  notifyAuthChanged();
}

export function clearTokens(): void {
  try {
    window.localStorage.removeItem(TOKENS_KEY);
  } catch {
    // Ignore storage failures.
  }
  notifyAuthChanged();
}

export function hasStoredTokens(): boolean {
  return readTokens() !== null;
}

export async function startGoogleLogin(): Promise<void> {
  const config = cognitoConfig();
  if (!config) throw new Error('Google sign-in is not configured for this deployment.');

  const verifier = randomUrlSafe(48);
  const state = randomUrlSafe(24);
  const returnTo =
    window.location.pathname === '/auth/callback'
      ? '/'
      : `${window.location.pathname}${window.location.search}`;
  try {
    window.sessionStorage.setItem(STATE_KEY, state);
    window.sessionStorage.setItem(VERIFIER_KEY, verifier);
    window.sessionStorage.setItem(RETURN_KEY, returnTo);
  } catch {
    // Ignore storage failures; callback validation will ask the user to retry.
  }

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    state,
    code_challenge: await codeChallenge(verifier),
    code_challenge_method: 'S256',
  });
  window.location.assign(`${baseUrl(config.domain)}/oauth2/authorize?${params.toString()}`);
}

export async function completeGoogleLogin(code: string, state: string): Promise<string> {
  const config = cognitoConfig();
  if (!config) throw new Error('Google sign-in is not configured for this deployment.');

  let expectedState: string | null = null;
  let verifier: string | null = null;
  let returnTo = '/';
  try {
    expectedState = window.sessionStorage.getItem(STATE_KEY);
    verifier = window.sessionStorage.getItem(VERIFIER_KEY);
    returnTo = window.sessionStorage.getItem(RETURN_KEY) ?? '/';
  } catch {
    // Treated as missing state below.
  }
  if (!expectedState || state !== expectedState) {
    throw new Error('Sign-in state did not match. Please try signing in again.');
  }
  if (!verifier) {
    throw new Error('Missing sign-in verifier. Please try signing in again.');
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl(config.domain)}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.clientId,
        code,
        redirect_uri: redirectUri(),
        code_verifier: verifier,
      }),
    });
  } catch {
    throw new Error('Could not reach the sign-in service. Check your connection and try again.');
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 160);
    } catch {
      // Ignore unreadable error bodies.
    }
    throw new Error(`Could not complete Google sign-in (${response.status}).${detail ? ` ${detail}` : ''}`);
  }

  const data = (await response.json()) as TokenResponse;
  if (!data.access_token) throw new Error('Sign-in response did not include an access token.');
  writeTokens({
    accessToken: data.access_token,
    idToken: data.id_token ?? '',
    refreshToken: data.refresh_token ?? '',
    expiresAt: Date.now() + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000,
  });
  try {
    window.sessionStorage.removeItem(STATE_KEY);
    window.sessionStorage.removeItem(VERIFIER_KEY);
    window.sessionStorage.removeItem(RETURN_KEY);
  } catch {
    // Ignore storage failures.
  }
  return returnTo.startsWith('/') ? returnTo : '/';
}

let refreshPromise: Promise<string | null> | null = null;

export async function getAccessToken(): Promise<string | null> {
  const config = cognitoConfig();
  if (!config) return null;
  const tokens = readTokens();
  if (!tokens) return null;
  if (Date.now() < tokens.expiresAt - 60_000) return tokens.accessToken;
  if (!tokens.refreshToken) {
    clearTokens();
    return null;
  }

  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const response = await fetch(`${baseUrl(config.domain)}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: config.clientId,
            refresh_token: tokens.refreshToken,
          }),
        });
        if (!response.ok) {
          clearTokens();
          return null;
        }
        const data = (await response.json()) as TokenResponse;
        if (!data.access_token) {
          clearTokens();
          return null;
        }
        writeTokens({
          accessToken: data.access_token,
          idToken: data.id_token ?? tokens.idToken,
          refreshToken: data.refresh_token ?? tokens.refreshToken,
          expiresAt: Date.now() + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000,
        });
        return data.access_token;
      } catch {
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

export function getSignedInUser(): { email: string | null; name: string | null } | null {
  const tokens = readTokens();
  if (!tokens?.idToken) return null;
  try {
    const parts = tokens.idToken.split('.');
    if (parts.length < 2) return null;
    const claims = JSON.parse(base64UrlDecode(parts[1])) as Record<string, unknown>;
    return {
      email: typeof claims.email === 'string' ? claims.email : null,
      name: typeof claims.name === 'string' ? claims.name : null,
    };
  } catch {
    return null;
  }
}

export function signOut(): void {
  const config = cognitoConfig();
  clearTokens();
  if (!config) {
    window.location.assign('/');
    return;
  }
  const params = new URLSearchParams({
    client_id: config.clientId,
    logout_uri: `${window.location.origin}/`,
  });
  window.location.assign(`${baseUrl(config.domain)}/logout?${params.toString()}`);
}
