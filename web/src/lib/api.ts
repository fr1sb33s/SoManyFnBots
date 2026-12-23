import { clearTokens, getAccessToken } from './cognitoAuth';
import { getRuntimeConfig } from './runtimeConfig';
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

async function authHeaders(init?: RequestInit): Promise<Headers> {
  const headers = new Headers(init?.headers);
  if (getRuntimeConfig().authMode === 'cognito') {
    const token = await getAccessToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const config = getRuntimeConfig();
  let response: Response;
  try {
    response = await fetch(input, { ...init, headers: await authHeaders(init) });
  } catch {
    throw new ApiError(
      config.authMode === 'local'
        ? 'Could not reach the local So Many Fn Bots server. Is it still running?'
        : 'Could not reach the So Many Fn Bots API. Check your connection and try again.',
      0,
      'NETWORK',
    );
  }
  if (response.status === 401 && config.authMode === 'cognito') {
    clearTokens();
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
    if (getRuntimeConfig().uploadMode !== 's3') {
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
