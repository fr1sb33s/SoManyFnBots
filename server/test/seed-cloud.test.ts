import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { seedLocalDynamoToCloud } from '../src/seed-cloud.js';
import { TestDynamo } from './dynamo-helper.js';

describe('seedLocalDynamoToCloud', () => {
  let dynamo: TestDynamo;
  let sourceTable: string;
  let targetTable: string;
  let doc: DynamoDBDocumentClient;
  let raw: DynamoDBClient;

  beforeEach(async () => {
    dynamo = new TestDynamo();
    await dynamo.start();
    sourceTable = dynamo.newTableName();
    targetTable = dynamo.newTableName();

    // Create both tables using the same schema as production/local MatchStore.
    const sourceStore = await dynamo.createStore({ tableName: sourceTable, userId: 'local' });
    const targetStore = await dynamo.createStore({ tableName: targetTable, userId: 'cloud' });
    sourceStore.close();
    targetStore.close();

    raw = new DynamoDBClient({
      endpoint: dynamo.endpoint,
      region: 'us-east-1',
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    });
    doc = DynamoDBDocumentClient.from(raw);

    const seedItems = [
      {
        pk: 'USER#local',
        sk: 'MATCH#m1',
        entityType: 'match',
        userId: 'local',
        id: 'm1',
        uploadVersion: 7,
        stats: { kills: 3, accuracy: 0.25 },
        map: null,
        tags: ['solo', 'win'],
        active: true,
      },
      {
        pk: 'USER#local',
        sk: 'MATCHDETAIL#m1',
        entityType: 'matchDetail',
        userId: 'local',
        matchId: 'm1',
        players: [{ name: 'Alpha', isBot: false }],
        eliminations: [],
      },
      {
        pk: 'USER#local',
        sk: 'MATCH#m2',
        entityType: 'match',
        userId: 'local',
        id: 'm2',
        uploadVersion: 7,
      },
      {
        pk: 'USER#local',
        sk: 'FAVORITE#p1',
        entityType: 'favorite',
        userId: 'local',
        playerId: 'p1',
        name: 'Pal',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        pk: 'USER#local',
        sk: 'WATCH#/tmp/replay.replay',
        entityType: 'watchFile',
        userId: 'local',
      },
      {
        pk: 'USER#local',
        sk: 'META#LEGACY_SQLITE_MIGRATED',
        entityType: 'meta',
        userId: 'local',
      },
      {
        pk: 'USER#local',
        sk: 'UNKNOWN#x',
        entityType: 'other',
        userId: 'local',
      },
      {
        pk: 'USER#other',
        sk: 'MATCH#m9',
        entityType: 'match',
        userId: 'other',
        id: 'm9',
      },
    ];
    for (const Item of seedItems) {
      await doc.send(new PutCommand({ TableName: sourceTable, Item }));
    }
  });

  afterEach(async () => {
    doc.destroy();
    raw.destroy();
    await dynamo.stop();
  });

  async function scanTable(tableName: string) {
    const output = await doc.send(new ScanCommand({ TableName: tableName }));
    return output.Items ?? [];
  }

  it('dry-runs by default, skipping local-only and other-user items', async () => {
    const logs: string[] = [];
    const result = await seedLocalDynamoToCloud({
      sourceEndpoint: dynamo.endpoint,
      sourceTable,
      sourceUser: 'local',
      targetTable,
      targetRegion: 'us-east-1',
      targetEndpoint: dynamo.endpoint,
      targetUser: 'sub-123',
      apply: false,
      log: (line) => logs.push(line),
    });

    expect(result.dryRun).toBe(true);
    expect(result.written).toBe(0);
    expect(result.counts).toEqual({ matches: 2, matchDetails: 1, favorites: 1 });
    expect(result.skipped).toEqual({ watch: 1, meta: 1, other: 1 });
    expect(result.warnings).toContain('MATCH#m2 has no matching MATCHDETAIL#m2 item.');
    expect(logs.some((line) => line.includes('Warning: MATCH#m2'))).toBe(true);
    expect(await scanTable(targetTable)).toHaveLength(0);
  });

  it('rewrites pk/userId, preserves attributes, and is idempotent', async () => {
    const options = {
      sourceEndpoint: dynamo.endpoint,
      sourceTable,
      sourceUser: 'local',
      targetTable,
      targetRegion: 'us-east-1',
      targetEndpoint: dynamo.endpoint,
      targetUser: 'sub-123',
      apply: true,
    };
    const first = await seedLocalDynamoToCloud(options);
    expect(first.written).toBe(4);

    const again = await seedLocalDynamoToCloud(options);
    expect(again.written).toBe(4);

    const targetItems = await scanTable(targetTable);
    expect(targetItems).toHaveLength(4);
    expect(targetItems.every((item) => item.pk === 'USER#sub-123')).toBe(true);
    expect(targetItems.every((item) => item.userId === 'sub-123')).toBe(true);

    const summary = targetItems.find((item) => item.sk === 'MATCH#m1');
    expect(summary).toMatchObject({
      id: 'm1',
      uploadVersion: 7,
      stats: { kills: 3, accuracy: 0.25 },
      map: null,
      tags: ['solo', 'win'],
      active: true,
    });
    const detail = targetItems.find((item) => item.sk === 'MATCHDETAIL#m1');
    expect(detail?.players).toEqual([{ name: 'Alpha', isBot: false }]);
    const favorite = targetItems.find((item) => item.sk === 'FAVORITE#p1');
    expect(favorite).toMatchObject({ playerId: 'p1', name: 'Pal', createdAt: '2026-01-01T00:00:00.000Z' });

    // Source partition remains intact; skipped items are not copied.
    const sourceItems = await scanTable(sourceTable);
    expect(sourceItems).toHaveLength(8);
    expect(targetItems.some((item) => String(item.sk).startsWith('WATCH#'))).toBe(false);
    expect(targetItems.some((item) => String(item.sk).startsWith('META#'))).toBe(false);
    expect(targetItems.some((item) => item.sk === 'UNKNOWN#x')).toBe(false);
    expect(targetItems.some((item) => item.sk === 'MATCH#m9')).toBe(false);
  });

  it('reports a readable error when the target table is missing', async () => {
    await expect(
      seedLocalDynamoToCloud({
        sourceEndpoint: dynamo.endpoint,
        sourceTable,
        sourceUser: 'local',
        targetTable: 'smfb-missing-table',
        targetRegion: 'us-east-1',
        targetEndpoint: dynamo.endpoint,
        targetUser: 'sub-123',
      }),
    ).rejects.toThrow(/Target table "smfb-missing-table" was not found/);
  });

  it('rejects a USER#-prefixed target user', async () => {
    await expect(
      seedLocalDynamoToCloud({
        sourceEndpoint: dynamo.endpoint,
        sourceTable,
        sourceUser: 'local',
        targetTable,
        targetRegion: 'us-east-1',
        targetEndpoint: dynamo.endpoint,
        targetUser: 'USER#sub-123',
      }),
    ).rejects.toThrow(/raw user ID/);
  });
});
