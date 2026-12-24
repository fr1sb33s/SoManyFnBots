import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AgentStore, type AgentCredentials } from './home.js';

export const AGENT_LOGIN_PORT = 53682;
export const AGENT_LOGIN_REDIRECT_URI = `http://localhost:${AGENT_LOGIN_PORT}/callback`;

export interface CloudRuntimeConfig {
  apiUrl: string;
  authMode: 'cognito';
  cognito: {
    domain: string;
    clientId: string;
    region?: string;
  };
}

export class AgentAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentAuthError';
  }
}

export function normalizeApiUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('An API URL is required.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid API URL: ${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('API URL must start with http:// or https://.');
  }
  return trimmed;
}

export async function fetchCloudConfig(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudRuntimeConfig> {
  const base = normalizeApiUrl(apiUrl);
  let response: Response;
  try {
    response = await fetchImpl(`${base}/api/config`, { headers: { accept: 'application/json' } });
  } catch {
    throw new Error(`Could not reach ${base}. Check your internet connection and the API URL.`);
  }
  if (!response.ok) {
    throw new Error(`Could not load deployment config from ${base}/api/config (HTTP ${response.status}).`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`The server at ${base} returned invalid JSON for /api/config.`);
  }
  const config = data as {
    authMode?: unknown;
    cognito?: { domain?: unknown; clientId?: unknown; region?: unknown };
  };
  if (
    config?.authMode !== 'cognito' ||
    typeof config.cognito?.domain !== 'string' ||
    !config.cognito.domain.trim() ||
    typeof config.cognito?.clientId !== 'string' ||
    !config.cognito.clientId.trim()
  ) {
    throw new Error(
      'That API URL is not a Google-enabled cloud deployment. Use the CloudFront AppUrl from the stack outputs.',
    );
  }
  return {
    apiUrl: base,
    authMode: 'cognito',
    cognito: {
      domain: config.cognito.domain.trim().replace(/\/+$/, ''),
      clientId: config.cognito.clientId.trim(),
      region: typeof config.cognito.region === 'string' ? config.cognito.region : undefined,
    },
  };
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown;
    return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function emailFromIdToken(idToken: string): string | null {
  const payload = decodeJwtPayload(idToken);
  return typeof payload?.email === 'string' ? payload.email : null;
}

export function buildAuthorizeUrl(options: {
  domain: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    scope: 'openid email profile',
    state: options.state,
    code_challenge: options.codeChallenge,
    code_challenge_method: 'S256',
    identity_provider: 'Google',
  });
  return `${options.domain.replace(/\/+$/, '')}/oauth2/authorize?${params.toString()}`;
}

interface TokenEndpointResponse {
  access_token?: unknown;
  id_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

export interface TokenSet {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string | null;
}

async function requestTokens(
  domain: string,
  body: URLSearchParams,
  fetchImpl: typeof fetch,
  now: () => number,
): Promise<TokenSet> {
  let response: Response;
  try {
    response = await fetchImpl(`${domain.replace(/\/+$/, '')}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch {
    throw new Error('Could not reach the Cognito token endpoint. Check your internet connection.');
  }
  let data: TokenEndpointResponse;
  try {
    data = (await response.json()) as TokenEndpointResponse;
  } catch {
    throw new Error(`Cognito returned an unreadable token response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const detail =
      typeof data.error_description === 'string'
        ? data.error_description
        : typeof data.error === 'string'
          ? data.error
          : `HTTP ${response.status}`;
    throw new Error(`Sign-in token exchange failed: ${detail}`);
  }
  if (typeof data.access_token !== 'string' || !data.access_token) {
    throw new Error('Cognito token response did not include an access token.');
  }
  const idToken = typeof data.id_token === 'string' ? data.id_token : '';
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) ? data.expires_in : 3600;
  return {
    accessToken: data.access_token,
    idToken,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : '',
    expiresAt: now() + expiresIn * 1000,
    email: emailFromIdToken(idToken),
  };
}

export async function exchangeAuthorizationCode(options: {
  domain: string;
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<TokenSet> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  return requestTokens(
    options.domain,
    new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: options.clientId,
      code: options.code,
      redirect_uri: options.redirectUri,
      code_verifier: options.codeVerifier,
    }),
    fetchImpl,
    now,
  );
}

export async function refreshAccessToken(options: {
  domain: string;
  clientId: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<TokenSet> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  return requestTokens(
    options.domain,
    new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: options.clientId,
      refresh_token: options.refreshToken,
    }),
    fetchImpl,
    now,
  );
}

export function openBrowser(url: string): void {
  const command =
    process.platform === 'win32'
      ? { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }
      : process.platform === 'darwin'
        ? { file: 'open', args: [url] }
        : { file: 'xdg-open', args: [url] };
  try {
    const child = spawn(command.file, command.args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      // The URL is always printed as a fallback.
    });
    child.unref();
  } catch {
    // The URL is always printed as a fallback.
  }
}

export interface LoginWithBrowserOptions {
  apiUrl: string;
  redirectUri?: string;
  openUrl?: (url: string) => void;
  noBrowser?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export async function loginWithBrowser(options: LoginWithBrowserOptions): Promise<AgentCredentials> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((line: string) => console.log(line));
  const redirectUri = options.redirectUri ?? AGENT_LOGIN_REDIRECT_URI;
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== 'http:') {
    throw new Error('Agent login redirect URI must use http://localhost.');
  }
  const port = Number(redirect.port || 80);
  const hostname = redirect.hostname;

  const runtime = await fetchCloudConfig(options.apiUrl, fetchImpl);
  const { verifier, challenge } = createPkcePair();
  const state = randomBytes(24).toString('base64url');

  let resolveCode: ((code: string) => void) | undefined;
  let rejectCode: ((error: Error) => void) | undefined;
  let settled = false;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((req, res) => {
    let requestUrl: URL;
    try {
      requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? redirect.host}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (requestUrl.pathname !== redirect.pathname) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const finish = (status: number, title: string, message: string): void => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>${title}</title></head><body style="font-family:system-ui;padding:40px"><h1>${title}</h1><p>${message}</p></body></html>`);
    };

    if (settled) {
      finish(200, 'Already handled', 'You can close this tab.');
      return;
    }
    const oauthError = requestUrl.searchParams.get('error_description') ?? requestUrl.searchParams.get('error');
    const code = requestUrl.searchParams.get('code');
    const returnedState = requestUrl.searchParams.get('state');

    if (oauthError) {
      settled = true;
      finish(400, 'Sign-in failed', oauthError);
      rejectCode?.(new Error(oauthError));
      return;
    }
    if (returnedState !== state) {
      settled = true;
      finish(400, 'Sign-in failed', 'The sign-in state did not match. Please try again.');
      rejectCode?.(new Error('Sign-in state did not match. Please try again.'));
      return;
    }
    if (!code) {
      settled = true;
      finish(400, 'Sign-in failed', 'Google sign-in did not return a code.');
      rejectCode?.(new Error('Google sign-in did not return a code.'));
      return;
    }
    settled = true;
    finish(200, 'Signed in to So Many Fn Bots', 'You can close this tab and return to the terminal.');
    resolveCode?.(code);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} is already in use. Close the other sign-in attempt and try again.`));
      } else {
        reject(error);
      }
    });
    server.listen(port, hostname, () => resolve());
  });

  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for Google sign-in. Please try again.')), timeoutMs);
  });

  try {
    const authorizeUrl = buildAuthorizeUrl({
      domain: runtime.cognito.domain,
      clientId: runtime.cognito.clientId,
      redirectUri,
      state,
      codeChallenge: challenge,
    });
    if (options.noBrowser) {
      log(`Open this URL in your browser to sign in:\n${authorizeUrl}`);
    } else {
      log('Opening your browser for Google sign-in…');
      log(`If it does not open automatically, visit:\n${authorizeUrl}`);
      try {
        (options.openUrl ?? openBrowser)(authorizeUrl);
      } catch {
        // Browser launch is best-effort; the URL was printed above.
      }
    }

    const code = await Promise.race([codePromise, timeoutPromise]);
    const tokens = await exchangeAuthorizationCode({
      domain: runtime.cognito.domain,
      clientId: runtime.cognito.clientId,
      code,
      redirectUri,
      codeVerifier: verifier,
      fetchImpl,
      now,
    });
    if (!tokens.refreshToken) {
      log('Warning: Cognito did not return a refresh token; you will need to sign in again when the access token expires.');
    }
    return {
      apiUrl: runtime.apiUrl,
      accessToken: tokens.accessToken,
      idToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      email: tokens.email,
    };
  } finally {
    if (timer) clearTimeout(timer);
    server.close();
  }
}

export interface TokenSource {
  getAccessToken(forceRefresh?: boolean): Promise<string>;
}

export class CredentialsManager implements TokenSource {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly options: {
      store: AgentStore;
      runtime: CloudRuntimeConfig;
      fetchImpl?: typeof fetch;
      now?: () => number;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const credentials = await this.options.store.loadCredentials();
    if (!credentials) {
      throw new AgentAuthError('Not signed in. Run "smfb-agent login --api-url <AppUrl>" first.');
    }
    if (!forceRefresh && credentials.expiresAt - 60_000 > this.now()) {
      return credentials.accessToken;
    }
    if (!credentials.refreshToken) {
      throw new AgentAuthError('Your sign-in has expired. Run "smfb-agent login" again.');
    }
    let refreshed: TokenSet;
    try {
      refreshed = await refreshAccessToken({
        domain: this.options.runtime.cognito.domain,
        clientId: this.options.runtime.cognito.clientId,
        refreshToken: credentials.refreshToken,
        fetchImpl: this.fetchImpl,
        now: this.now,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new AgentAuthError(`Could not refresh your sign-in (${detail}). Run "smfb-agent login" again.`);
    }
    const updated: AgentCredentials = {
      ...credentials,
      apiUrl: this.options.runtime.apiUrl,
      accessToken: refreshed.accessToken,
      idToken: refreshed.idToken || credentials.idToken,
      refreshToken: refreshed.refreshToken || credentials.refreshToken,
      expiresAt: refreshed.expiresAt,
      email: refreshed.email ?? credentials.email,
    };
    await this.options.store.saveCredentials(updated);
    return updated.accessToken;
  }
}

/** Small helper used by tests to bind the loopback callback to an ephemeral port. */
export async function getEphemeralPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo | null;
  const port = address?.port ?? 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
