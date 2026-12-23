import { existsSync } from 'node:fs';
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  type DynamoDBClientConfig,
} from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { sha256Hex, sortSummaries, summarizeOpponents } from './analyze.js';
import type { LegacyWatchedFile } from './legacy-sqlite.js';
import type {
  EliminationBreakdown,
  DeviceBreakdown,
  FavoritePlayer,
  FavoritePlayerRef,
  MatchDetail,
  MatchElimination,
  MatchEliminator,
  MatchPlayer,
  MatchSummary,
  MatchTeam,
  OpponentReport,
} from './types.js';

export type WatchedFileStatus = 'imported' | 'error';

export interface WatchedFileState {
  path: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  matchId: string | null;
  uploadVersion: number;
  status: WatchedFileStatus;
  error: string | null;
  attempts: number;
  lastAttemptAt: string;
}

export interface MatchStoreOptions {
  tableName: string;
  /** Optional DynamoDB endpoint (e.g. http://127.0.0.1:8000 for DynamoDB Local). */
  endpoint?: string;
  region?: string;
  /** Default user namespace for single-user mode. Future auth passes userId per call. */
  userId?: string;
  /** Optional pre-DynamoDB SQLite library to import once into the default user's partition. */
  legacySqlitePath?: string | null;
  /** Clock override used for favorite creation timestamps. */
  now?: () => string;
  /** Auto-create the table when missing (default true; set false in cloud/IaC mode). */
  autoCreateTable?: boolean;
}

export const DEFAULT_USER_ID = 'local';

const USER_PK_PREFIX = 'USER#';
const MATCH_PREFIX = 'MATCH#';
const MATCH_DETAIL_PREFIX = 'MATCHDETAIL#';
const FAVORITE_PREFIX = 'FAVORITE#';
const WATCH_PREFIX = 'WATCH#';
const LEGACY_SQLITE_MIGRATION_SK = 'META#LEGACY_SQLITE_MIGRATED';

type StoredItem = Record<string, unknown>;

interface StoredFavorite {
  playerId: string;
  name: string;
  createdAt: string;
}

function userPk(userId: string): string {
  return `${USER_PK_PREFIX}${userId}`;
}

function matchSk(matchId: string): string {
  return `${MATCH_PREFIX}${matchId}`;
}

function matchDetailSk(matchId: string): string {
  return `${MATCH_DETAIL_PREFIX}${matchId}`;
}

function favoriteSk(playerId: string): string {
  return `${FAVORITE_PREFIX}${playerId}`;
}

function watchSk(filePath: string): string {
  return `${WATCH_PREFIX}${filePath}`;
}

function matchIdForFingerprint(fingerprint: string): string {
  // Must match buildMatch(): id = `m_${sha256Hex(fingerprint).slice(0, 12)}`.
  return `m_${sha256Hex(fingerprint).slice(0, 12)}`;
}

function timeValue(playedAt: string | null, importedAt: string): number {
  const played = playedAt ? Date.parse(playedAt) : Number.NaN;
  if (Number.isFinite(played)) return played;
  const imported = Date.parse(importedAt);
  return Number.isFinite(imported) ? imported : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isConditionalCheckFailed(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: string }).name === 'ConditionalCheckFailedException'
  );
}

/**
 * DynamoDB-backed match library in a single table with pk/sk keys.
 *
 * Every user gets an isolated partition (`pk = USER#<userId>`), so adding auth
 * and multi-tenancy later only requires passing the authenticated user ID to
 * these methods. Sort keys under that partition:
 *
 *   MATCH#<id>            match summary (list view, favorites lookup)
 *   MATCHDETAIL#<id>      players, teams, eliminations, parser version
 *   FAVORITE#<playerId>   saved favorite player (name + createdAt)
 *   WATCH#<path>          watcher state for automatic folder imports
 *   META#<key>            per-user migration markers
 *
 * Match IDs are derived deterministically from the replay fingerprint, so
 * duplicate detection is a direct lookup instead of a secondary index.
 */
export class MatchStore {
  private readonly tableName: string;
  private readonly defaultUserId: string;
  private readonly legacySqlitePath: string | null;
  private readonly now: () => string;
  private readonly autoCreateTable: boolean;
  private readonly client: DynamoDBClient;
  private readonly doc: DynamoDBDocumentClient;

  constructor(options: MatchStoreOptions) {
    const tableName = options.tableName?.trim();
    if (!tableName) throw new Error('A DynamoDB table name is required.');
    this.tableName = tableName;

    const userId = (options.userId ?? DEFAULT_USER_ID).trim();
    if (!userId) throw new Error('A default user ID is required.');
    this.defaultUserId = userId;
    this.legacySqlitePath = options.legacySqlitePath ?? null;
    this.now = options.now ?? (() => new Date().toISOString());
    this.autoCreateTable = options.autoCreateTable ?? true;

    const config: DynamoDBClientConfig = {
      region: options.region?.trim() || process.env.AWS_REGION?.trim() || 'us-east-1',
    };
    if (options.endpoint?.trim()) {
      config.endpoint = options.endpoint.trim();
      // DynamoDB Local accepts any credentials; real AWS uses the default chain.
      config.credentials = {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID?.trim() || 'local',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY?.trim() || 'local',
      };
    }

    this.client = new DynamoDBClient(config);
    this.doc = DynamoDBDocumentClient.from(this.client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async init(): Promise<void> {
    if (this.autoCreateTable) await this.ensureTable();
    await this.migrateLegacySqlite();
  }

  close(): void {
    this.client.destroy();
  }

  private resolveUser(userId?: string): string {
    const value = (userId ?? this.defaultUserId).trim();
    if (!value) throw new Error('A user ID is required.');
    return value;
  }

  private async ensureTable(): Promise<void> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const described = await this.client.send(new DescribeTableCommand({ TableName: this.tableName }));
        const status = described.Table?.TableStatus;
        if (status === 'ACTIVE') return;
      } catch (error) {
        const name = (error as { name?: string }).name;
        if (name === 'ResourceNotFoundException') {
          try {
            await this.client.send(
              new CreateTableCommand({
                TableName: this.tableName,
                BillingMode: 'PAY_PER_REQUEST',
                AttributeDefinitions: [
                  { AttributeName: 'pk', AttributeType: 'S' },
                  { AttributeName: 'sk', AttributeType: 'S' },
                ],
                KeySchema: [
                  { AttributeName: 'pk', KeyType: 'HASH' },
                  { AttributeName: 'sk', KeyType: 'RANGE' },
                ],
              }),
            );
          } catch (createError) {
            if ((createError as { name?: string }).name !== 'ResourceInUseException') {
              throw createError;
            }
          }
        } else if (!(error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode) {
          // DynamoDB Local may still be starting up (connection refused/reset).
          await sleep(250);
          continue;
        } else {
          throw error;
        }
      }
      await sleep(100);
    }
    throw new Error(
      `DynamoDB table "${this.tableName}" did not become ACTIVE. Check SMFB_DYNAMODB_ENDPOINT and credentials.`,
    );
  }

  private async migrateLegacySqlite(): Promise<void> {
    const sqlitePath = this.legacySqlitePath;
    if (!sqlitePath || !existsSync(sqlitePath)) return;

    const user = this.defaultUserId;
    const marker = await this.getItem(user, LEGACY_SQLITE_MIGRATION_SK);
    if (marker) return;

    const { readLegacySqliteLibrary } = await import('./legacy-sqlite.js');
    const library = readLegacySqliteLibrary(sqlitePath);
    let importedMatches = 0;
    for (const detail of library.matches) {
      const existing = await this.getItem(user, matchSk(detail.id));
      if (existing) continue;
      await this.putDetailItem(detail, user);
      await this.putSummaryItem(detail, user);
      importedMatches += 1;
    }

    for (const favorite of library.favorites) {
      await this.putFavoriteItem(user, favorite.playerId, favorite.name, favorite.createdAt);
    }
    for (const watched of library.watchedFiles) {
      await this.putWatchItem(user, watched);
    }

    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: userPk(user),
          sk: LEGACY_SQLITE_MIGRATION_SK,
          entityType: 'meta',
          userId: user,
          migratedAt: this.now(),
          source: sqlitePath,
        },
      }),
    );

    if (importedMatches > 0 || library.favorites.length > 0 || library.watchedFiles.length > 0) {
      console.log(
        `[smfb] Migrated ${importedMatches} matches, ${library.favorites.length} favorites and ${library.watchedFiles.length} watched-file records from legacy SQLite library ${sqlitePath}.`,
      );
    }
  }

  private buildSummaryItem(detail: MatchDetail, user: string): StoredItem {
    const players: MatchPlayer[] = Array.isArray(detail.players) ? detail.players : [];
    const realPlayerIds = [
      ...new Set(
        players
          .filter((player) => player && !player.isBot)
          .map((player) => (typeof player.playerId === 'string' ? player.playerId.trim() : ''))
          .filter(Boolean),
      ),
    ];
    const legacyPlayers = players.some(
      (player) => player && !player.isBot && !player.isReplayOwner && !('playerId' in player),
    );

    const item: StoredItem = {
      pk: userPk(user),
      sk: matchSk(detail.id),
      entityType: 'match',
      userId: user,
      id: detail.id,
      importedAt: detail.importedAt,
      sourceFile: detail.sourceFile,
      fingerprint: detail.fingerprint,
      uploadVersion: detail.uploadVersion ?? 0,
      playedAt: detail.playedAt ?? null,
      startedAtUtc: detail.startedAtUtc ?? null,
      durationMs: detail.durationMs,
      playlist: detail.playlist,
      build: detail.build,
      map: detail.map ?? null,
      lobby: detail.lobby,
      result: detail.result,
      owner: detail.owner ?? null,
      stats: detail.stats ?? null,
      realPlayerIds,
      hasOwner: detail.owner != null,
      legacyPlayers,
    };
    if (Object.prototype.hasOwnProperty.call(detail, 'eliminatedBy')) {
      item.eliminatedBy = detail.eliminatedBy ?? null;
    }
    if (detail.eliminationBreakdown !== undefined) {
      item.eliminationBreakdown = detail.eliminationBreakdown;
    }
    if (detail.deviceBreakdown !== undefined) {
      item.deviceBreakdown = detail.deviceBreakdown;
    }
    return item;
  }

  private buildDetailItem(detail: MatchDetail, user: string): StoredItem {
    const item: StoredItem = {
      pk: userPk(user),
      sk: matchDetailSk(detail.id),
      entityType: 'matchDetail',
      userId: user,
      matchId: detail.id,
      players: Array.isArray(detail.players) ? detail.players : [],
      teams: Array.isArray(detail.teams) ? detail.teams : [],
      parserLibraryVersion: detail.parserLibraryVersion ?? 'unknown',
    };
    if (Object.prototype.hasOwnProperty.call(detail, 'eliminations')) {
      item.eliminations = detail.eliminations ?? [];
    }
    return item;
  }

  private summaryFromItem(item: StoredItem): MatchSummary {
    const summary = {
      id: String(item.id),
      importedAt: String(item.importedAt),
      sourceFile: String(item.sourceFile),
      fingerprint: String(item.fingerprint),
      uploadVersion: typeof item.uploadVersion === 'number' ? item.uploadVersion : 0,
      playedAt: (item.playedAt as string | null) ?? null,
      startedAtUtc: (item.startedAtUtc as string | null) ?? null,
      durationMs: Number(item.durationMs ?? 0),
      playlist: item.playlist,
      build: item.build,
      map: (item.map as string | null) ?? null,
      lobby: item.lobby,
      result: item.result,
      owner: (item.owner ?? null) as MatchSummary['owner'],
      stats: (item.stats ?? null) as MatchSummary['stats'],
    } as MatchSummary;
    if ('eliminatedBy' in item) {
      summary.eliminatedBy = item.eliminatedBy as MatchEliminator | null;
    }
    if ('eliminationBreakdown' in item) {
      summary.eliminationBreakdown = item.eliminationBreakdown as EliminationBreakdown | undefined;
    }
    if ('deviceBreakdown' in item) {
      summary.deviceBreakdown = item.deviceBreakdown as DeviceBreakdown | undefined;
    }
    return summary;
  }

  private detailFromItems(summaryItem: StoredItem, detailItem: StoredItem): MatchDetail {
    const detail = {
      ...this.summaryFromItem(summaryItem),
      players: Array.isArray(detailItem.players) ? (detailItem.players as MatchPlayer[]) : [],
      teams: Array.isArray(detailItem.teams) ? (detailItem.teams as MatchTeam[]) : [],
      parserLibraryVersion:
        typeof detailItem.parserLibraryVersion === 'string' ? detailItem.parserLibraryVersion : 'unknown',
    } as MatchDetail;
    if ('eliminations' in detailItem) {
      detail.eliminations = (detailItem.eliminations ?? []) as MatchElimination[];
    }
    return detail;
  }

  private async getItem(user: string, sk: string): Promise<StoredItem | undefined> {
    const output = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: userPk(user), sk } }),
    );
    return output.Item as StoredItem | undefined;
  }

  private async queryItems(user: string, skPrefix: string): Promise<StoredItem[]> {
    const items: StoredItem[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const output = await this.doc.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
          ExpressionAttributeNames: { '#pk': 'pk', '#sk': 'sk' },
          ExpressionAttributeValues: { ':pk': userPk(user), ':prefix': skPrefix },
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      items.push(...((output.Items ?? []) as StoredItem[]));
      exclusiveStartKey = output.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);
    return items;
  }

  private async putSummaryItem(detail: MatchDetail, user: string, conditionNew = false): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: this.buildSummaryItem(detail, user),
        ...(conditionNew
          ? { ConditionExpression: 'attribute_not_exists(pk) AND attribute_not_exists(sk)' }
          : {}),
      }),
    );
  }

  private async putDetailItem(detail: MatchDetail, user: string, conditionNew = false): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: this.buildDetailItem(detail, user),
        ...(conditionNew
          ? { ConditionExpression: 'attribute_not_exists(pk) AND attribute_not_exists(sk)' }
          : {}),
      }),
    );
  }

  private async putFavoriteItem(
    user: string,
    playerId: string,
    name: string,
    createdAt: string,
  ): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: userPk(user),
          sk: favoriteSk(playerId),
          entityType: 'favorite',
          userId: user,
          playerId,
          name,
          createdAt,
        },
      }),
    );
  }

  private async putWatchItem(user: string, state: WatchedFileState | LegacyWatchedFile): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: userPk(user),
          sk: watchSk(state.path),
          entityType: 'watchFile',
          userId: user,
          path: state.path,
          fileName: state.fileName,
          size: state.size,
          mtimeMs: state.mtimeMs,
          matchId: state.matchId,
          uploadVersion: state.uploadVersion,
          status: state.status,
          error: state.error,
          attempts: state.attempts,
          lastAttemptAt: state.lastAttemptAt,
        },
      }),
    );
  }

  private async loadFavorites(user: string): Promise<StoredFavorite[]> {
    const items = await this.queryItems(user, FAVORITE_PREFIX);
    return items
      .map((item) => ({
        playerId: String(item.playerId),
        name: String(item.name),
        createdAt: String(item.createdAt),
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.playerId.localeCompare(b.playerId));
  }

  private favoriteRefsForItem(item: StoredItem, favorites: StoredFavorite[]): FavoritePlayerRef[] {
    const ids = Array.isArray(item.realPlayerIds)
      ? new Set(item.realPlayerIds.filter((value): value is string => typeof value === 'string'))
      : new Set<string>();
    return favorites
      .filter((favorite) => ids.has(favorite.playerId))
      .map((favorite) => ({ playerId: favorite.playerId, name: favorite.name }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
          a.playerId.localeCompare(b.playerId),
      );
  }

  private async loadAllItems(
    user: string,
  ): Promise<{ summaryItems: StoredItem[]; detailItems: StoredItem[] }> {
    const [summaryItems, detailItems] = await Promise.all([
      this.queryItems(user, MATCH_PREFIX),
      this.queryItems(user, MATCH_DETAIL_PREFIX),
    ]);
    return { summaryItems, detailItems };
  }

  async list(userId?: string): Promise<MatchSummary[]> {
    const user = this.resolveUser(userId);
    const [summaryItems, favorites] = await Promise.all([
      this.queryItems(user, MATCH_PREFIX),
      this.loadFavorites(user),
    ]);
    const summaries = summaryItems.map((item) => {
      const summary = this.summaryFromItem(item);
      const refs = this.favoriteRefsForItem(item, favorites);
      if (refs.length > 0) summary.favoritePlayers = refs;
      return summary;
    });
    return sortSummaries(summaries);
  }

  async get(id: string, userId?: string): Promise<MatchDetail | undefined> {
    const user = this.resolveUser(userId);
    const [summaryItem, detailItem] = await Promise.all([
      this.getItem(user, matchSk(id)),
      this.getItem(user, matchDetailSk(id)),
    ]);
    if (!summaryItem || !detailItem) return undefined;
    const detail = this.detailFromItems(summaryItem, detailItem);
    const favorites = await this.loadFavorites(user);
    const refs = this.favoriteRefsForItem(summaryItem, favorites);
    if (refs.length > 0) detail.favoritePlayers = refs;
    return detail;
  }

  async findByFingerprint(fingerprint: string, userId?: string): Promise<MatchDetail | undefined> {
    const detail = await this.get(matchIdForFingerprint(fingerprint), userId);
    return detail && detail.fingerprint === fingerprint ? detail : undefined;
  }

  /** All stored match details (including players), for maintenance/tests. */
  async listDetails(userId?: string): Promise<MatchDetail[]> {
    const user = this.resolveUser(userId);
    const [{ summaryItems, detailItems }, favorites] = await Promise.all([
      this.loadAllItems(user),
      this.loadFavorites(user),
    ]);
    const detailByMatch = new Map(detailItems.map((item) => [String(item.matchId), item]));
    const summaryById = new Map(summaryItems.map((item) => [String(item.id), item]));
    const ordered = sortSummaries(summaryItems.map((item) => this.summaryFromItem(item)));

    const details: MatchDetail[] = [];
    for (const summary of ordered) {
      const summaryItem = summaryById.get(summary.id);
      const detailItem = detailByMatch.get(summary.id);
      if (!summaryItem || !detailItem) continue;
      const detail = this.detailFromItems(summaryItem, detailItem);
      const refs = this.favoriteRefsForItem(summaryItem, favorites);
      if (refs.length > 0) detail.favoritePlayers = refs;
      details.push(detail);
    }
    return details;
  }

  /**
   * Frequent real-player opponents across the user's matches, using the same
   * pure aggregation rules as summarizeOpponents() (keyed by player ID,
   * teammates and AI excluded, legacy matches without player IDs reported
   * separately).
   */
  async opponentReport(userId?: string): Promise<OpponentReport> {
    const user = this.resolveUser(userId);
    const { summaryItems, detailItems } = await this.loadAllItems(user);
    const detailByMatch = new Map(detailItems.map((item) => [String(item.matchId), item]));
    const details: MatchDetail[] = [];
    for (const summaryItem of summaryItems) {
      const detailItem = detailByMatch.get(String(summaryItem.id));
      if (detailItem) details.push(this.detailFromItems(summaryItem, detailItem));
    }
    return summarizeOpponents(details);
  }

  async getWatchedFile(filePath: string, userId?: string): Promise<WatchedFileState | undefined> {
    const user = this.resolveUser(userId);
    const item = await this.getItem(user, watchSk(filePath));
    if (!item) return undefined;
    return {
      path: String(item.path),
      fileName: String(item.fileName),
      size: Number(item.size ?? 0),
      mtimeMs: Number(item.mtimeMs ?? 0),
      matchId: (item.matchId as string | null) ?? null,
      uploadVersion: Number(item.uploadVersion ?? 0),
      status: item.status === 'error' ? 'error' : 'imported',
      error: (item.error as string | null) ?? null,
      attempts: Number(item.attempts ?? 0),
      lastAttemptAt: String(item.lastAttemptAt ?? ''),
    };
  }

  async upsertWatchedFile(state: WatchedFileState, userId?: string): Promise<void> {
    await this.putWatchItem(this.resolveUser(userId), state);
  }

  async listFavorites(userId?: string): Promise<FavoritePlayer[]> {
    const user = this.resolveUser(userId);
    const [favorites, summaryItems] = await Promise.all([
      this.loadFavorites(user),
      this.queryItems(user, MATCH_PREFIX),
    ]);
    return favorites.map((favorite) => {
      let matches = 0;
      let latest: { time: number; id: string; playedAt: string | null; importedAt: string } | undefined;
      for (const item of summaryItems) {
        const ids = Array.isArray(item.realPlayerIds)
          ? (item.realPlayerIds as unknown[]).filter((value): value is string => typeof value === 'string')
          : [];
        if (!ids.includes(favorite.playerId)) continue;
        matches += 1;
        const id = String(item.id);
        const playedAt = (item.playedAt as string | null) ?? null;
        const importedAt = String(item.importedAt ?? '');
        const time = timeValue(playedAt, importedAt);
        if (!latest || time > latest.time || (time === latest.time && id > latest.id)) {
          latest = { time, id, playedAt, importedAt };
        }
      }
      return {
        playerId: favorite.playerId,
        name: favorite.name,
        createdAt: favorite.createdAt,
        matches,
        lastSeen: latest ? (latest.playedAt ?? latest.importedAt) : null,
        lastMatchId: latest?.id ?? null,
      };
    });
  }

  async addFavorite(
    playerId: string,
    name: string,
    userId?: string,
  ): Promise<{ favorite: FavoritePlayer; created: boolean }> {
    const user = this.resolveUser(userId);
    const normalizedId = playerId.trim();
    const normalizedName = name.trim();
    if (!normalizedId || !normalizedName) {
      throw new Error('A player ID and username are required.');
    }
    const existing = await this.getItem(user, favoriteSk(normalizedId));
    const createdAt = existing ? String(existing.createdAt) : this.now();
    await this.putFavoriteItem(user, normalizedId, normalizedName, createdAt);
    const favorite = (await this.listFavorites(user)).find((entry) => entry.playerId === normalizedId);
    if (!favorite) throw new Error('Could not save favorite.');
    return { favorite, created: !existing };
  }

  async removeFavorite(playerId: string, userId?: string): Promise<boolean> {
    const user = this.resolveUser(userId);
    const existing = await this.getItem(user, favoriteSk(playerId));
    if (!existing) return false;
    await this.doc.send(
      new DeleteCommand({ TableName: this.tableName, Key: { pk: userPk(user), sk: favoriteSk(playerId) } }),
    );
    return true;
  }

  async add(detail: MatchDetail, userId?: string): Promise<void> {
    const user = this.resolveUser(userId);
    try {
      await this.putDetailItem(detail, user, true);
    } catch (error) {
      if (isConditionalCheckFailed(error)) {
        throw new Error(`Match ${detail.id} already exists.`);
      }
      throw error;
    }
    try {
      await this.putSummaryItem(detail, user, true);
    } catch (error) {
      // Do not leave an orphaned detail item behind when the summary write fails.
      await this.doc
        .send(
          new DeleteCommand({
            TableName: this.tableName,
            Key: { pk: userPk(user), sk: matchDetailSk(detail.id) },
          }),
        )
        .catch(() => undefined);
      if (isConditionalCheckFailed(error)) {
        throw new Error(`Match ${detail.id} already exists.`);
      }
      throw error;
    }
  }

  /** Replaces an existing record (used when a stale upload is reparsed). */
  async replace(existingId: string, detail: MatchDetail, userId?: string): Promise<void> {
    const user = this.resolveUser(userId);
    if (existingId !== detail.id) {
      await this.deleteMatchItems(existingId, user);
    }
    await this.putDetailItem(detail, user);
    await this.putSummaryItem(detail, user);
  }

  private async deleteMatchItems(id: string, user: string): Promise<void> {
    await Promise.all([
      this.doc.send(
        new DeleteCommand({ TableName: this.tableName, Key: { pk: userPk(user), sk: matchSk(id) } }),
      ),
      this.doc.send(
        new DeleteCommand({ TableName: this.tableName, Key: { pk: userPk(user), sk: matchDetailSk(id) } }),
      ),
    ]);
  }

  async remove(id: string, userId?: string): Promise<boolean> {
    const user = this.resolveUser(userId);
    const existing = await this.getItem(user, matchSk(id));
    if (!existing) return false;
    await this.deleteMatchItems(id, user);
    return true;
  }
}
