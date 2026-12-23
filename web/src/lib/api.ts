import type { FavoritePlayer, ImportResult, MatchDetail, MatchSummary, OpponentReport } from '../types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function readResponse<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;

  let message = `Request failed (${response.status}).`;
  let code: string | undefined;
  try {
    const body = (await response.json()) as { error?: { message?: string; code?: string } };
    if (body.error?.message) message = body.error.message;
    code = body.error?.code;
  } catch {
    // Non-JSON error body; keep the generic message.
  }
  throw new ApiError(message, response.status, code);
}

export const isCloudPocMode = import.meta.env.VITE_CLOUD_MODE === 'poc';
const POC_KEY_STORAGE_KEY = 'smfb:poc-key';

export function getPocKey(): string {
  try {
    return window.localStorage.getItem(POC_KEY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setPocKey(key: string): void {
  try {
    window.localStorage.setItem(POC_KEY_STORAGE_KEY, key);
  } catch {
    // Ignore storage failures (private mode / blocked storage).
  }
}

export function clearPocKey(): void {
  try {
    window.localStorage.removeItem(POC_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

async function authHeaders(init?: RequestInit): Promise<Headers> {
  const headers = new Headers(init?.headers);
  if (isCloudPocMode) {
    const key = getPocKey();
    if (key) headers.set('x-smfb-poc-key', key);
  }
  return headers;
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, { ...init, headers: await authHeaders(init) });
  } catch {
    throw new ApiError(
      isCloudPocMode
        ? 'Could not reach the So Many Fn Bots API. Check your connection and try again.'
        : 'Could not reach the local So Many Fn Bots server. Is it still running?',
      0,
      'NETWORK',
    );
  }
  return readResponse<T>(response);
}

export function friendlyError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export const api = {
  async listMatches(): Promise<MatchSummary[]> {
    const data = await request<{ matches: MatchSummary[] }>('/api/matches');
    return data.matches;
  },

  async getMatch(id: string): Promise<MatchDetail> {
    const data = await request<{ match: MatchDetail }>(`/api/matches/${encodeURIComponent(id)}`);
    return data.match;
  },

  async getOpponents(): Promise<OpponentReport> {
    return request<OpponentReport>('/api/opponents');
  },

  async listFavorites(): Promise<FavoritePlayer[]> {
    const data = await request<{ favorites: FavoritePlayer[] }>('/api/favorites');
    return data.favorites;
  },

  async addFavorite(playerId: string, name: string): Promise<{ favorite: FavoritePlayer; created: boolean }> {
    return request<{ favorite: FavoritePlayer; created: boolean }>('/api/favorites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, name }),
    });
  },

  async removeFavorite(playerId: string): Promise<void> {
    await request<{ ok: true }>(`/api/favorites/${encodeURIComponent(playerId)}`, { method: 'DELETE' });
  },

  async deleteMatch(id: string): Promise<void> {
    await request<{ ok: true }>(`/api/matches/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async importReplay(file: File): Promise<ImportResult> {
    if (!isCloudPocMode) {
      const form = new FormData();
      form.append('replay', file, file.name);
      return request<ImportResult>('/api/matches/import', { method: 'POST', body: form });
    }

    const presigned = await request<{
      uploadUrl: string;
      method: string;
      key: string;
      headers: Record<string, string>;
      expiresIn: number;
    }>('/api/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name }),
    });

    let uploadResponse: Response;
    try {
      uploadResponse = await fetch(presigned.uploadUrl, {
        method: presigned.method,
        headers: presigned.headers,
        body: file,
      });
    } catch {
      throw new ApiError(
        'Could not upload the replay to S3. Check your connection and try again.',
        0,
        'UPLOAD_NETWORK',
      );
    }
    if (!uploadResponse.ok) {
      throw new ApiError(
        `Replay upload failed (${uploadResponse.status}).`,
        uploadResponse.status,
        'UPLOAD_FAILED',
      );
    }

    return request<ImportResult>('/api/uploads/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: presigned.key, fileName: file.name }),
    });
  },
};

/** Verifies a POC access key before the app starts loading data in cloud mode. */
export async function checkPocKey(key: string): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch('/api/matches', { headers: { 'x-smfb-poc-key': key } });
  } catch {
    throw new ApiError(
      'Could not reach the So Many Fn Bots API. Check your connection and try again.',
      0,
      'NETWORK',
    );
  }
  if (response.ok) return true;
  if (response.status === 401) return false;
  await readResponse(response);
  return false;
}
