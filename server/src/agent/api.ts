import { createReadStream } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { TokenSource } from './auth.js';

export class AgentApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AgentApiError';
  }
}

export interface PresignedUpload {
  uploadUrl: string;
  method: string;
  key: string;
  headers: Record<string, string>;
  expiresIn: number;
}

export interface RemoteImportResult {
  match: {
    id: string;
    lobby?: {
      bots?: number;
      realPlayers?: number;
    };
  };
  duplicate?: boolean;
  reparsed?: boolean;
}

export function uploadFileToPresignedUrl(
  presigned: PresignedUpload,
  filePath: string,
  size: number,
  timeoutMs = 10 * 60_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(presigned.uploadUrl);
    } catch {
      reject(new Error('The server returned an invalid upload URL.'));
      return;
    }
    const transport = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
    if (!transport) {
      reject(new Error(`Unsupported upload URL protocol: ${url.protocol}`));
      return;
    }
    const headers: Record<string, string> = {
      ...presigned.headers,
      'Content-Length': String(size),
    };
    const request = transport.request(
      url,
      { method: presigned.method || 'PUT', headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => {
          if (chunks.length < 8) chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          if (status >= 200 && status < 300) {
            resolve();
            return;
          }
          const detail = Buffer.concat(chunks).toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 180);
          reject(new Error(`Replay upload failed (HTTP ${status}).${detail ? ` ${detail}` : ''}`));
        });
      },
    );
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error('Replay upload timed out.'));
    });
    request.on('error', reject);

    const stream = createReadStream(filePath);
    stream.on('error', (error) => {
      request.destroy(error);
    });
    stream.pipe(request);
  });
}

async function responseError(response: Response): Promise<{ message: string; code?: string }> {
  let message = `Request failed (${response.status}).`;
  let code: string | undefined;
  try {
    const body = (await response.json()) as { error?: { message?: unknown; code?: unknown } };
    if (typeof body.error?.message === 'string' && body.error.message) message = body.error.message;
    if (typeof body.error?.code === 'string') code = body.error.code;
  } catch {
    // Non-JSON error body; keep the generic message.
  }
  return { message, code };
}

/**
 * Authenticated client for the cloud upload flow:
 * POST /api/uploads -> PUT presigned S3 URL -> POST /api/uploads/complete.
 * Retries a request once after forcing a Cognito token refresh on HTTP 401.
 */
export class AgentApi {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: {
      apiUrl: string;
      tokens: TokenSource;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async authFetch(pathname: string, init: RequestInit = {}): Promise<Response> {
    const base = this.options.apiUrl.replace(/\/+$/, '');
    const send = async (token: string): Promise<Response> => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      headers.set('accept', 'application/json');
      try {
        return await this.fetchImpl(`${base}${pathname}`, { ...init, headers });
      } catch {
        throw new AgentApiError(
          'Could not reach the So Many Fn Bots API. Check your internet connection and try again.',
          0,
          'NETWORK',
        );
      }
    };

    let response = await send(await this.options.tokens.getAccessToken());
    if (response.status === 401) {
      response = await send(await this.options.tokens.getAccessToken(true));
    }
    if (!response.ok) {
      const { message, code } = await responseError(response);
      throw new AgentApiError(message, response.status, code);
    }
    return response;
  }

  async createUpload(fileName: string): Promise<PresignedUpload> {
    const response = await this.authFetch('/api/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName }),
    });
    const data = (await response.json().catch(() => null)) as Partial<PresignedUpload> | null;
    if (
      !data ||
      typeof data.uploadUrl !== 'string' ||
      !data.uploadUrl ||
      typeof data.key !== 'string' ||
      !data.key ||
      (data.method !== undefined && typeof data.method !== 'string') ||
      (data.headers !== undefined &&
        (typeof data.headers !== 'object' || data.headers === null || Array.isArray(data.headers)))
    ) {
      throw new AgentApiError('The server returned an invalid upload response.', 502, 'BAD_RESPONSE');
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(data.headers ?? {})) {
      if (typeof value === 'string') headers[key] = value;
    }
    return {
      uploadUrl: data.uploadUrl,
      method: typeof data.method === 'string' && data.method ? data.method : 'PUT',
      key: data.key,
      headers,
      expiresIn: typeof data.expiresIn === 'number' ? data.expiresIn : 0,
    };
  }

  async completeUpload(key: string, fileName: string): Promise<RemoteImportResult> {
    const response = await this.authFetch('/api/uploads/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, fileName }),
      signal: AbortSignal.timeout(180_000),
    });
    const data = (await response.json().catch(() => null)) as Partial<RemoteImportResult> | null;
    if (!data || !data.match || typeof data.match.id !== 'string' || !data.match.id) {
      throw new AgentApiError('The server returned an invalid import response.', 502, 'BAD_RESPONSE');
    }
    return data as RemoteImportResult;
  }

  async importReplay(filePath: string, fileName: string, size: number): Promise<RemoteImportResult> {
    const presigned = await this.createUpload(fileName);
    await uploadFileToPresignedUrl(presigned, filePath, size);
    return this.completeUpload(presigned.key, fileName);
  }
}
