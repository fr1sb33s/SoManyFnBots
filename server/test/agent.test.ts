import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentApi } from '../src/agent/api.js';
import {
  AgentAuthError,
  CredentialsManager,
  buildAuthorizeUrl,
  createPkcePair,
  getEphemeralPort,
  loginWithBrowser,
  refreshAccessToken,
  type CloudRuntimeConfig,
  type TokenSource,
} from '../src/agent/auth.js';
import { AgentStore } from '../src/agent/home.js';
import { RemoteReplayWatcher, type AgentWatchLogger } from '../src/agent/watcher.js';
import { parseAgentArgs, runCli } from '../src/agent/cli.js';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function listen(handler: http.RequestListener): Promise<{ server: http.Server; url: string; port: number }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${address.port}`, port: address.port };
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function fakeIdToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function captureLogger(): { logger: AgentWatchLogger; lines: string[]; warnings: string[] } {
  const lines: string[] = [];
  const warnings: string[] = [];
  return {
    lines,
    warnings,
    logger: { log: (line) => lines.push(line), warn: (line) => warnings.push(line) },
  };
}

describe('agent PKCE and OAuth helpers', () => {
  it('builds a PKCE authorize URL with S256 and Google identity provider', () => {
    const { verifier, challenge } = createPkcePair();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    const url = new URL(
      buildAuthorizeUrl({
        domain: 'https://cognito.example',
        clientId: 'client-123',
        redirectUri: 'http://localhost:53682/callback',
        state: 'state-1',
        codeChallenge: challenge,
      }),
    );
    expect(url.origin + url.pathname).toBe('https://cognito.example/oauth2/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:53682/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(challenge);
    expect(url.searchParams.get('identity_provider')).toBe('Google');
    expect(url.searchParams.get('state')).toBe('state-1');
  });

  it('completes the loopback login flow and exchanges the code with PKCE', async () => {
    const port = await getEphemeralPort();
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const idToken = fakeIdToken({ email: 'agent@example.com', sub: 'user-1' });
    const tokenRequests: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://cloud.example/api/config') {
        return new Response(
          JSON.stringify({
            authMode: 'cognito',
            uploadMode: 's3',
            cognito: { domain: 'https://cognito.example', clientId: 'client-123', region: 'us-east-2' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://cognito.example/oauth2/token') {
        tokenRequests.push(new URLSearchParams(String(init?.body ?? '')));
        return new Response(
          JSON.stringify({
            access_token: 'access-1',
            id_token: idToken,
            refresh_token: 'refresh-1',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    let authorizeParams: URLSearchParams | null = null;
    const logs: string[] = [];
    const credentials = await loginWithBrowser({
      apiUrl: 'https://cloud.example/',
      redirectUri,
      fetchImpl,
      now: () => 1_000_000,
      timeoutMs: 5_000,
      log: (line) => logs.push(line),
      openUrl: (url) => {
        const parsed = new URL(url);
        authorizeParams = parsed.searchParams;
        const callback = new URL(redirectUri);
        callback.searchParams.set('code', 'auth-code-1');
        callback.searchParams.set('state', parsed.searchParams.get('state') ?? '');
        void fetch(callback);
      },
    });

    expect(authorizeParams?.get('client_id')).toBe('client-123');
    expect(authorizeParams?.get('redirect_uri')).toBe(redirectUri);
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0].get('grant_type')).toBe('authorization_code');
    expect(tokenRequests[0].get('code')).toBe('auth-code-1');
    expect(tokenRequests[0].get('redirect_uri')).toBe(redirectUri);
    expect(tokenRequests[0].get('code_verifier')).toBeTruthy();
    expect(credentials).toMatchObject({
      apiUrl: 'https://cloud.example',
      accessToken: 'access-1',
      idToken,
      refreshToken: 'refresh-1',
      expiresAt: 4_600_000,
      email: 'agent@example.com',
    });
    expect(logs.some((line) => line.includes('Opening your browser'))).toBe(true);
  });

  it('rejects a callback whose state does not match', async () => {
    const port = await getEphemeralPort();
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://cloud.example/api/config') {
        return new Response(
          JSON.stringify({
            authMode: 'cognito',
            uploadMode: 's3',
            cognito: { domain: 'https://cognito.example', clientId: 'client-123' },
          }),
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    await expect(
      loginWithBrowser({
        apiUrl: 'https://cloud.example',
        redirectUri,
        fetchImpl,
        timeoutMs: 2_000,
        log: () => {},
        openUrl: (url) => {
          const parsed = new URL(url);
          void fetch(`${redirectUri}?code=bad&state=wrong-state-${parsed.searchParams.get('state')}`);
        },
      }),
    ).rejects.toThrow(/state did not match/i);
  });

  it('refreshes an expired access token and persists updated credentials', async () => {
    const home = await makeTempDir('smfb-agent-home-');
    const store = new AgentStore(home);
    const runtime: CloudRuntimeConfig = {
      apiUrl: 'https://cloud.example',
      authMode: 'cognito',
      cognito: { domain: 'https://cognito.example', clientId: 'client-123' },
    };
    await store.saveCredentials({
      apiUrl: runtime.apiUrl,
      accessToken: 'old-access',
      idToken: fakeIdToken({ email: 'old@example.com' }),
      refreshToken: 'refresh-old',
      expiresAt: 1_000,
      email: 'old@example.com',
    });

    const requests: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe('https://cognito.example/oauth2/token');
      requests.push(new URLSearchParams(String(init?.body ?? '')));
      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          id_token: fakeIdToken({ email: 'new@example.com' }),
          refresh_token: 'refresh-new',
          expires_in: 7200,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const manager = new CredentialsManager({ store, runtime, fetchImpl, now: () => 10_000 });
    expect(await manager.getAccessToken()).toBe('new-access');
    expect(requests[0].get('grant_type')).toBe('refresh_token');
    expect(requests[0].get('refresh_token')).toBe('refresh-old');

    const saved = await store.loadCredentials();
    expect(saved).toMatchObject({
      accessToken: 'new-access',
      refreshToken: 'refresh-new',
      expiresAt: 7_210_000,
      email: 'new@example.com',
    });

    // Valid token is returned without calling the token endpoint again.
    const fresh = new CredentialsManager({ store, runtime, fetchImpl, now: () => 10_000 });
    expect(await fresh.getAccessToken()).toBe('new-access');
    expect(requests).toHaveLength(1);

    await store.clearCredentials();
    await expect(fresh.getAccessToken()).rejects.toBeInstanceOf(AgentAuthError);
  });

  it('refreshAccessToken surfaces Cognito error details', async () => {
    await expect(
      refreshAccessToken({
        domain: 'https://cognito.example',
        clientId: 'client-123',
        refreshToken: 'expired',
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token expired' }), {
            status: 400,
          }),
      }),
    ).rejects.toThrow(/Refresh token expired/);
  });
});

describe('agent API upload flow', () => {
  it('presigns, streams the file to S3, and completes the import', async () => {
    const replayBytes = Buffer.from('fake replay bytes for agent upload');
    let uploadedBody = Buffer.alloc(0);
    let uploadedContentLength: string | undefined;
    let uploadedContentType: string | undefined;
    const presignAuth: string[] = [];
    const completeAuth: string[] = [];
    let completeBody: Record<string, unknown> | null = null;

    const api = await listen(async (req, res) => {
      const body = await readRequestBody(req);
      if (req.method === 'POST' && req.url === '/api/uploads') {
        presignAuth.push(String(req.headers.authorization));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            uploadUrl: `http://127.0.0.1:${(res.socket?.localPort ?? 0)}/s3/upload?X-Amz-Signature=secret`,
            method: 'PUT',
            key: 'uploads/sub-123/upload-file.replay',
            headers: { 'Content-Type': 'application/octet-stream' },
            expiresIn: 900,
          }),
        );
        return;
      }
      if (req.method === 'PUT' && req.url?.startsWith('/s3/upload')) {
        uploadedBody = body;
        uploadedContentLength = String(req.headers['content-length']);
        uploadedContentType = String(req.headers['content-type']);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/uploads/complete') {
        completeAuth.push(String(req.headers.authorization));
        completeBody = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            match: { id: 'm_agent1', lobby: { bots: 2, realPlayers: 5 } },
            duplicate: false,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    // The presigned URL needs the actual port; patch the handler by pointing at the server's URL.
    // (The responder above uses the socket local port, which matches api.port.)
    expect(api.url).toContain(String(api.port));

    const dir = await makeTempDir('smfb-agent-upload-');
    const filePath = path.join(dir, 'cloud.replay');
    await writeFile(filePath, replayBytes);
    const tokenSource: TokenSource = { getAccessToken: async () => 'token-1' };
    const client = new AgentApi({ apiUrl: api.url, tokens: tokenSource });
    const result = await client.importReplay(filePath, 'cloud.replay', replayBytes.length);

    expect(result.match.id).toBe('m_agent1');
    expect(uploadedBody.equals(replayBytes)).toBe(true);
    expect(uploadedContentLength).toBe(String(replayBytes.length));
    expect(uploadedContentType).toBe('application/octet-stream');
    expect(presignAuth).toEqual(['Bearer token-1']);
    expect(completeAuth).toEqual(['Bearer token-1']);
    expect(completeBody).toEqual({ key: 'uploads/sub-123/upload-file.replay', fileName: 'cloud.replay' });
  });

  it('retries once with a refreshed token after HTTP 401', async () => {
    const tokensSeen: Array<string | undefined> = [];
    let presignCalls = 0;
    const api = await listen(async (req, res) => {
      await readRequestBody(req);
      const auth = req.headers.authorization;
      tokensSeen.push(auth);
      if (req.url === '/api/uploads') {
        presignCalls += 1;
        if (auth !== 'Bearer fresh-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Your session has expired.' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uploadUrl: 'http://127.0.0.1:1/unused', key: 'k', headers: {} }));
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired' } }));
    });

    const tokenCalls: boolean[] = [];
    const tokenSource: TokenSource = {
      getAccessToken: async (forceRefresh = false) => {
        tokenCalls.push(forceRefresh);
        return forceRefresh ? 'fresh-token' : 'stale-token';
      },
    };
    const client = new AgentApi({ apiUrl: api.url, tokens: tokenSource });
    await expect(client.createUpload('x.replay')).resolves.toMatchObject({ key: 'k' });
    expect(presignCalls).toBe(2);
    expect(tokenCalls).toEqual([false, true]);
    expect(tokensSeen).toEqual(['Bearer stale-token', 'Bearer fresh-token']);
  });
});

describe('RemoteReplayWatcher', () => {
  it('waits for files to settle, uploads once, persists state, and retries failures with backoff', async () => {
    const home = await makeTempDir('smfb-agent-watch-home-');
    const watchDir = await makeTempDir('smfb-agent-watch-dir-');
    const store = new AgentStore(home);
    const baseTime = 1_000_000_000_000;
    let now = baseTime;
    const uploaded: string[] = [];
    let failNext = false;

    const firstPath = path.join(watchDir, 'first.replay');
    await writeFile(firstPath, 'first replay');
    await utimes(firstPath, baseTime / 1000, baseTime / 1000);

    const capture = captureLogger();
    const upload = async (filePath: string, fileName: string) => {
      if (failNext && fileName === 'second.replay') {
        throw new Error('network unavailable');
      }
      uploaded.push(filePath);
      return {
        match: { id: `m_${fileName.replace('.replay', '')}`, lobby: { bots: 1, realPlayers: 2 } },
        duplicate: false,
      };
    };
    const watcher = new RemoteReplayWatcher({
      watchDir,
      store,
      upload,
      intervalMs: 1_000,
      settleMs: 5_000,
      retryBaseMs: 1_000,
      retryMaxMs: 10_000,
      now: () => now,
      logger: capture.logger,
    });

    // Fresh file waits for the settle window.
    now = baseTime + 1_000;
    let stats = await watcher.scan();
    expect(stats.waiting).toBe(1);
    expect(uploaded).toHaveLength(0);

    // Once settled it uploads and persists state.
    now = baseTime + 6_000;
    stats = await watcher.scan();
    expect(stats.uploaded).toBe(1);
    expect(uploaded).toEqual([firstPath]);
    let state = await store.loadState();
    expect(state.files[firstPath]).toMatchObject({
      status: 'imported',
      matchId: 'm_first',
      size: 12,
    });
    expect(capture.lines.some((line) => line.includes('Uploaded first.replay (1 bots, 2 real players)'))).toBe(true);
    expect(await readFile(firstPath, 'utf8')).toBe('first replay');

    // A second watcher instance (e.g. after restart) skips the unchanged file.
    const restarted = new RemoteReplayWatcher({
      watchDir,
      store,
      upload,
      intervalMs: 1_000,
      settleMs: 5_000,
      retryBaseMs: 1_000,
      retryMaxMs: 10_000,
      now: () => now,
      logger: capture.logger,
    });
    stats = await restarted.scan();
    expect(stats.unchanged).toBe(1);
    expect(uploaded).toHaveLength(1);

    // Failed upload is recorded and retried after exponential backoff.
    const secondPath = path.join(watchDir, 'second.replay');
    await writeFile(secondPath, 'second replay');
    await utimes(secondPath, baseTime / 1000, baseTime / 1000);
    failNext = true;
    stats = await restarted.scan();
    expect(stats.failed).toBe(1);
    state = await store.loadState();
    expect(state.files[secondPath]).toMatchObject({ status: 'error', attempts: 1, error: 'network unavailable' });
    expect(capture.warnings.some((line) => line.includes('Could not upload second.replay (attempt 1)'))).toBe(true);

    now += 500; // still inside retryBaseMs backoff
    stats = await restarted.scan();
    expect(stats.retrying).toBe(1);
    expect(uploaded).toHaveLength(1);

    now += 1_000; // now past backoff
    failNext = false;
    stats = await restarted.scan();
    expect(stats.uploaded).toBe(1);
    expect(uploaded).toHaveLength(2);
    state = await store.loadState();
    expect(state.files[secondPath]).toMatchObject({ status: 'imported', attempts: 0, matchId: 'm_second' });

    // Duplicate responses are marked imported without being re-uploaded later.
    const thirdPath = path.join(watchDir, 'third.replay');
    await writeFile(thirdPath, 'third replay');
    await utimes(thirdPath, baseTime / 1000, baseTime / 1000);
    const duplicateWatcher = new RemoteReplayWatcher({
      watchDir,
      store,
      upload: async () => ({ match: { id: 'm_third' }, duplicate: true }),
      intervalMs: 1_000,
      settleMs: 5_000,
      now: () => now + 60_000,
      logger: capture.logger,
    });
    stats = await duplicateWatcher.scan();
    expect(stats.duplicates).toBe(1);
    stats = await duplicateWatcher.scan();
    expect(stats.unchanged).toBe(3);
  });
});

describe('agent CLI parsing', () => {
  it('parses watch options, --once and --interval=seconds', () => {
    const parsed = parseAgentArgs([
      'watch',
      '--dir',
      '/tmp/demos',
      '--interval=15',
      '--settle',
      '5',
      '--once',
    ]);
    expect(parsed).toMatchObject({
      command: 'watch',
      dir: '/tmp/demos',
      intervalMs: 15_000,
      settleMs: 5_000,
      once: true,
      noBrowser: false,
    });
  });

  it('parses start/stop commands and rejects unknown commands/options', () => {
    expect(parseAgentArgs(['start', '--dir', '/tmp/demos', '--settle=10'])).toMatchObject({
      command: 'start',
      dir: '/tmp/demos',
      settleMs: 10_000,
    });
    expect(parseAgentArgs(['stop']).command).toBe('stop');
    expect(parseAgentArgs([]).command).toBe('help');
    expect(() => parseAgentArgs(['bogus'])).toThrow(/Unknown command/);
    expect(() => parseAgentArgs(['watch', '--dir'])).toThrow(/requires a value/);
    expect(() => parseAgentArgs(['watch', '--bogus'])).toThrow(/Unknown argument/);
  });

  it('prints guidance when login has no API URL configured', async () => {
    const home = await makeTempDir('smfb-agent-cli-home-');
    const lines: string[] = [];
    const code = await runCli(['login'], {
      homeDir: home,
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/No API URL configured/);
  });
});
