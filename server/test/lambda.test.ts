import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMatch } from '../src/analyze.js';
import { handler, type LambdaHttpEvent } from '../src/lambda.js';
import { MatchStore } from '../src/store.js';
import type { MatchDetail } from '../src/types.js';
import { TestDynamo } from './dynamo-helper.js';
import { makeElimination, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'poc.replay', fileHash: 'poc-hash', now: '2026-12-23T10:00:00.000Z', uploadVersion: 7 };
const POC_KEY = 'test-poc-api-key-123456';
const dynamo = new TestDynamo();

let detail: MatchDetail;

function event(
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: unknown } = {},
): LambdaHttpEvent {
  return {
    requestContext: { http: { method, path } },
    headers: options.headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  };
}

function authorized(method: string, path: string, body?: unknown): LambdaHttpEvent {
  return event(method, path, { headers: { 'x-smfb-poc-key': POC_KEY }, body });
}

beforeAll(async () => {
  await dynamo.start();
  const tableName = dynamo.newTableName();
  const seed = new MatchStore({
    tableName,
    endpoint: dynamo.endpoint,
    region: 'us-east-1',
    userId: 'poc',
  });
  await seed.init();
  detail = buildMatch(makeRawPayload({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] }), meta);
  await seed.add(detail);
  seed.close();

  process.env.SMFB_DYNAMODB_TABLE = tableName;
  process.env.SMFB_DYNAMODB_ENDPOINT = dynamo.endpoint;
  process.env.SMFB_DYNAMODB_REGION = 'us-east-1';
  process.env.SMFB_USER_ID = 'poc';
  process.env.SMFB_POC_API_KEY = POC_KEY;
  process.env.SMFB_DYNAMODB_AUTO_CREATE = 'false';
  process.env.SMFB_UPLOAD_BUCKET = 'smfb-poc-test-bucket';
  process.env.SMFB_UPLOAD_VERSION = '7';
  process.env.AWS_ACCESS_KEY_ID = 'test';
  process.env.AWS_SECRET_ACCESS_KEY = 'test';
  process.env.AWS_REGION = 'us-east-1';
});

afterAll(async () => {
  await dynamo.stop();
});

describe('POC Lambda handler', () => {
  it('serves public runtime config', async () => {
    const response = await handler(event('GET', '/api/config'));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ authMode: 'poc', uploadMode: 's3' });
  });

  it('serves health without auth and protects API routes with the POC key', async () => {
    const health = await handler(event('GET', '/api/health'));
    expect(health.statusCode).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ ok: true, name: 'so-many-fn-bots' });

    const unauthorized = await handler(event('GET', '/api/matches'));
    expect(unauthorized.statusCode).toBe(401);
    expect(JSON.parse(unauthorized.body)).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('lists and reads matches using DynamoDB', async () => {
    const list = await handler(authorized('GET', '/api/matches'));
    expect(list.statusCode).toBe(200);
    const listBody = JSON.parse(list.body) as { matches: Array<{ id: string }> };
    expect(listBody.matches.map((m) => m.id)).toEqual([detail.id]);
    expect(listBody.matches[0]).not.toHaveProperty('players');

    const get = await handler(authorized('GET', `/api/matches/${detail.id}`));
    expect(get.statusCode).toBe(200);
    const getBody = JSON.parse(get.body) as { match: { id: string; players: unknown[] } };
    expect(getBody.match.id).toBe(detail.id);
    expect(getBody.match.players).toHaveLength(detail.players.length);

    const missing = await handler(authorized('GET', '/api/matches/m_missing'));
    expect(missing.statusCode).toBe(404);
  });

  it('serves opponents and favorites using DynamoDB', async () => {
    const opponents = await handler(authorized('GET', '/api/opponents'));
    expect(opponents.statusCode).toBe(200);
    const report = JSON.parse(opponents.body) as {
      opponents: Array<{ playerId: string; matches: number }>;
      analyzedMatches: number;
    };
    expect(report.analyzedMatches).toBe(1);
    expect(report.opponents.map((o) => o.playerId)).toEqual(['RIVAL']);

    const created = await handler(authorized('POST', '/api/favorites', { playerId: 'RIVAL', name: 'Rival' }));
    expect(created.statusCode).toBe(201);
    const updated = await handler(authorized('POST', '/api/favorites', { playerId: 'RIVAL', name: 'Rival Renamed' }));
    expect(updated.statusCode).toBe(200);
    expect(JSON.parse(updated.body)).toMatchObject({ created: false, favorite: { name: 'Rival Renamed' } });

    const favorites = await handler(authorized('GET', '/api/favorites'));
    expect(JSON.parse(favorites.body)).toMatchObject({
      favorites: [{ playerId: 'RIVAL', name: 'Rival Renamed', matches: 1 }],
    });

    const bad = await handler(authorized('POST', '/api/favorites', { playerId: ' ', name: '' }));
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(bad.body)).toMatchObject({ error: { code: 'BAD_FAVORITE' } });

    const removed = await handler(authorized('DELETE', '/api/favorites/RIVAL'));
    expect(removed.statusCode).toBe(200);
    const missing = await handler(authorized('DELETE', '/api/favorites/RIVAL'));
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toMatchObject({ error: { code: 'FAVORITE_NOT_FOUND' } });
  });

  it('deletes a match and returns 404 afterwards', async () => {
    const deleted = await handler(authorized('DELETE', `/api/matches/${detail.id}`));
    expect(deleted.statusCode).toBe(200);
    expect(JSON.parse(deleted.body)).toEqual({ ok: true });

    const missing = await handler(authorized('GET', `/api/matches/${detail.id}`));
    expect(missing.statusCode).toBe(404);
    const deleteAgain = await handler(authorized('DELETE', `/api/matches/${detail.id}`));
    expect(deleteAgain.statusCode).toBe(404);
  });

  it('creates a presigned S3 upload URL for .replay files', async () => {
    const response = await handler(authorized('POST', '/api/uploads', { fileName: 'match.replay' }));
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      uploadUrl: string;
      method: string;
      key: string;
      headers: Record<string, string>;
    };
    expect(body.method).toBe('PUT');
    expect(body.key).toMatch(/^uploads\/poc\/[0-9a-f-]+\/match\.replay$/);
    expect(body.uploadUrl).toContain('smfb-poc-test-bucket');
    expect(body.uploadUrl).toContain(body.key);
    expect(body.headers['Content-Type']).toBe('application/octet-stream');

    const badType = await handler(authorized('POST', '/api/uploads', { fileName: 'notes.txt' }));
    expect(badType.statusCode).toBe(400);
    expect(JSON.parse(badType.body)).toMatchObject({ error: { code: 'INVALID_FILE_TYPE' } });
  });

  it('rejects complete requests with an invalid upload key', async () => {
    const response = await handler(authorized('POST', '/api/uploads/complete', { key: '../secret' }));
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'BAD_UPLOAD_KEY' } });
  });

  it('advertises Cognito config and requires a bearer token when Cognito is configured', async () => {
    process.env.SMFB_COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
    process.env.SMFB_COGNITO_CLIENT_ID = 'test-client-id';
    process.env.SMFB_COGNITO_DOMAIN = 'https://smfb-test.auth.us-east-1.amazoncognito.com';
    try {
      const config = await handler(event('GET', '/api/config'));
      expect(config.statusCode).toBe(200);
      expect(JSON.parse(config.body)).toEqual({
        authMode: 'cognito',
        uploadMode: 's3',
        cognito: {
          domain: 'https://smfb-test.auth.us-east-1.amazoncognito.com',
          clientId: 'test-client-id',
          region: 'us-east-1',
        },
      });
      const unauthorized = await handler(event('GET', '/api/matches'));
      expect(unauthorized.statusCode).toBe(401);
      expect(JSON.parse(unauthorized.body)).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    } finally {
      delete process.env.SMFB_COGNITO_USER_POOL_ID;
      delete process.env.SMFB_COGNITO_CLIENT_ID;
      delete process.env.SMFB_COGNITO_DOMAIN;
    }
  });
});
