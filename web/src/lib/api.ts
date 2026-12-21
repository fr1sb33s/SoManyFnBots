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

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch {
    throw new ApiError('Could not reach the local So Many Fn Bots server. Is it still running?', 0, 'NETWORK');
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
    const form = new FormData();
    form.append('replay', file, file.name);
    return request<ImportResult>('/api/matches/import', { method: 'POST', body: form });
  },
};
