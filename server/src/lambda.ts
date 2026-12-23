import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { importReplayFile, sanitizeFileName } from './importer.js';
import { ExecutableReplayDecoder, ReplayDecodeError, DEFAULT_DECODE_TIMEOUT_MS } from './parser.js';
import { MatchStore } from './store.js';
import { loadUploadVersion, parseUploadVersion } from './version.js';

export interface LambdaHttpEvent {
  rawPath?: string;
  path?: string;
  requestContext?: { http?: { method?: string; path?: string } };
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export interface LambdaHttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

class LambdaHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'LambdaHttpError';
  }
}

const MAX_REPLAY_BYTES = 250 * 1024 * 1024;
const PRESIGN_EXPIRES_SECONDS = 15 * 60;
const UPLOAD_KEY_PREFIX = 'uploads/';

let storePromise: Promise<MatchStore> | undefined;
let uploadVersionPromise: Promise<number> | undefined;
let s3Client: S3Client | undefined;
let decoder: ExecutableReplayDecoder | undefined;
let cognitoVerifier: ReturnType<typeof CognitoJwtVerifier.create> | undefined;
let ssmClient: SSMClient | undefined;
let cognitoClientIdPromise: Promise<string | null> | undefined;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}.`);
  return value;
}

function runtimeRegion(): string {
  return (
    process.env.SMFB_COGNITO_REGION?.trim() ||
    process.env.SMFB_DYNAMODB_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    'us-east-2'
  );
}

async function getCognitoClientId(): Promise<string | null> {
  const direct = process.env.SMFB_COGNITO_CLIENT_ID?.trim();
  if (direct) return direct;
  const parameterName = process.env.SMFB_COGNITO_CLIENT_ID_PARAM?.trim();
  if (!parameterName) return null;
  if (!cognitoClientIdPromise) {
    cognitoClientIdPromise = (async () => {
      if (!ssmClient) ssmClient = new SSMClient({ region: runtimeRegion() });
      const output = await ssmClient.send(new GetParameterCommand({ Name: parameterName }));
      return output.Parameter?.Value?.trim() || null;
    })().catch(() => null);
  }
  return cognitoClientIdPromise;
}

async function cognitoConfig(): Promise<{
  userPoolId: string;
  clientId: string;
  domain: string;
  region: string;
} | null> {
  const userPoolId = process.env.SMFB_COGNITO_USER_POOL_ID?.trim();
  if (!userPoolId) return null;
  const clientId = await getCognitoClientId();
  if (!clientId) return null;
  return {
    userPoolId,
    clientId,
    domain: process.env.SMFB_COGNITO_DOMAIN?.trim() || '',
    region: runtimeRegion(),
  };
}

function safeUserSegment(userId: string): string {
  const cleaned = userId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return cleaned || 'user';
}

function getStore(): Promise<MatchStore> {
  if (!storePromise) {
    storePromise = (async () => {
      const store = new MatchStore({
        tableName: requiredEnv('SMFB_DYNAMODB_TABLE'),
        region: process.env.SMFB_DYNAMODB_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-east-2',
        endpoint: process.env.SMFB_DYNAMODB_ENDPOINT?.trim() || undefined,
        userId: process.env.SMFB_USER_ID?.trim() || 'poc',
        autoCreateTable: process.env.SMFB_DYNAMODB_AUTO_CREATE === 'true',
      });
      await store.init();
      return store;
    })();
  }
  return storePromise;
}

function getS3(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({
      region: process.env.SMFB_DYNAMODB_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-east-2',
      ...(process.env.SMFB_S3_ENDPOINT?.trim() ? { endpoint: process.env.SMFB_S3_ENDPOINT.trim() } : {}),
    });
  }
  return s3Client;
}

function getDecoder(): ExecutableReplayDecoder {
  if (!decoder) {
    const timeoutRaw = Number(process.env.SMFB_DECODE_TIMEOUT_MS ?? DEFAULT_DECODE_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_DECODE_TIMEOUT_MS;
    decoder = new ExecutableReplayDecoder(
      process.env.SMFB_PARSER_EXE?.trim() || '/var/task/parser/ReplayDecoder',
      timeoutMs,
    );
  }
  return decoder;
}

function getUploadVersion(): Promise<number> {
  if (!uploadVersionPromise) {
    const raw = process.env.SMFB_UPLOAD_VERSION?.trim();
    uploadVersionPromise = raw
      ? Promise.resolve(parseUploadVersion(raw))
      : loadUploadVersion(process.env.SMFB_UPLOAD_VERSION_FILE ?? path.join(process.cwd(), 'versions.txt'));
  }
  return uploadVersionPromise;
}

function jsonResponse(statusCode: number, body: unknown): LambdaHttpResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}

function headerValue(event: LambdaHttpEvent, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(event.headers ?? {})) {
    if (key.toLowerCase() === target && typeof value === 'string') return value;
  }
  return undefined;
}

function parseJsonBody<T>(event: LambdaHttpEvent): T {
  if (!event.body) return {} as T;
  const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new LambdaHttpError(400, 'BAD_JSON', 'Request body is not valid JSON.');
  }
}

function requirePocAuth(event: LambdaHttpEvent): void {
  const expected = process.env.SMFB_POC_API_KEY?.trim();
  if (!expected) {
    throw new LambdaHttpError(500, 'POC_KEY_NOT_CONFIGURED', 'The POC API key is not configured.');
  }
  const provided = headerValue(event, 'x-smfb-poc-key');
  if (!provided || provided !== expected) {
    throw new LambdaHttpError(401, 'UNAUTHORIZED', 'Provide the POC API key in the x-smfb-poc-key header.');
  }
}

async function authenticate(event: LambdaHttpEvent): Promise<string> {
  const cognito = await cognitoConfig();
  if (!cognito) {
    // Legacy/local POC fallback when Cognito env vars are not configured (tests/dev).
    requirePocAuth(event);
    return process.env.SMFB_USER_ID?.trim() || 'poc';
  }

  const authorization = headerValue(event, 'authorization')?.trim();
  if (!authorization || !authorization.toLowerCase().startsWith('bearer ')) {
    throw new LambdaHttpError(401, 'UNAUTHORIZED', 'Sign in with Google to continue.');
  }
  const token = authorization.slice(7).trim();
  if (!token) throw new LambdaHttpError(401, 'UNAUTHORIZED', 'Sign in with Google to continue.');
  if (!cognitoVerifier) {
    cognitoVerifier = CognitoJwtVerifier.create({
      userPoolId: cognito.userPoolId,
      tokenUse: 'access',
      clientId: cognito.clientId,
    });
  }
  try {
    const payload = await cognitoVerifier.verify(token);
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new Error('Token has no subject.');
    }
    return payload.sub;
  } catch {
    throw new LambdaHttpError(401, 'UNAUTHORIZED', 'Your session has expired. Sign in again.');
  }
}

function isNotFoundError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

async function createPresignedUpload(event: LambdaHttpEvent, userId: string): Promise<LambdaHttpResult> {
  const body = parseJsonBody<{ fileName?: unknown }>(event);
  const requestedName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName : 'replay.replay';
  if (path.extname(requestedName).toLowerCase() !== '.replay') {
    throw new LambdaHttpError(400, 'INVALID_FILE_TYPE', 'Only Fortnite .replay files can be imported.');
  }
  const bucket = requiredEnv('SMFB_UPLOAD_BUCKET');
  const key = `${UPLOAD_KEY_PREFIX}${safeUserSegment(userId)}/${randomUUID()}/${sanitizeFileName(requestedName)}`;
  const uploadUrl = await getSignedUrl(
    getS3(),
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: 'application/octet-stream',
    }),
    { expiresIn: PRESIGN_EXPIRES_SECONDS },
  );
  return jsonResponse(200, {
    uploadUrl,
    method: 'PUT',
    key,
    headers: { 'Content-Type': 'application/octet-stream' },
    expiresIn: PRESIGN_EXPIRES_SECONDS,
  });
}

async function completeUpload(event: LambdaHttpEvent, userId: string): Promise<LambdaHttpResult> {
  const body = parseJsonBody<{ key?: unknown; fileName?: unknown }>(event);
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  const userPrefix = `${UPLOAD_KEY_PREFIX}${safeUserSegment(userId)}/`;
  if (!key || !key.startsWith(userPrefix) || key.includes('..')) {
    throw new LambdaHttpError(400, 'BAD_UPLOAD_KEY', 'Provide the upload key returned when the upload was created.');
  }
  const originalName =
    typeof body.fileName === 'string' && body.fileName.trim()
      ? body.fileName
      : path.basename(key);

  const bucket = requiredEnv('SMFB_UPLOAD_BUCKET');
  const s3 = getS3();

  let size: number;
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    size = Number(head.ContentLength ?? 0);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new LambdaHttpError(404, 'UPLOAD_NOT_FOUND', 'That upload was not found or has already been processed.');
    }
    throw error;
  }
  if (size <= 0) throw new LambdaHttpError(400, 'EMPTY_FILE', 'That replay file is empty.');
  if (size > MAX_REPLAY_BYTES) {
    throw new LambdaHttpError(413, 'FILE_TOO_LARGE', 'That replay is larger than the 250 MB limit.');
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'smfb-lambda-'));
  const replayPath = path.join(tmpDir, sanitizeFileName(originalName));
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!object.Body) throw new LambdaHttpError(500, 'UPLOAD_READ_FAILED', 'Could not read the uploaded replay.');
    await pipeline(Readable.from(object.Body as AsyncIterable<Uint8Array>), createWriteStream(replayPath));

    try {
      const result = await importReplayFile({
        store: await getStore(),
        decoder: getDecoder(),
        uploadVersion: await getUploadVersion(),
        filePath: replayPath,
        originalName,
        userId,
      });
      return jsonResponse(result.duplicate || result.reparsed ? 200 : 201, result);
    } catch (error) {
      if (error instanceof ReplayDecodeError) {
        throw new LambdaHttpError(422, 'DECODE_FAILED', error.message);
      }
      throw error;
    }
  } finally {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch((error) => {
      console.warn('[smfb] Could not delete staged replay:', error instanceof Error ? error.message : String(error));
    });
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function handler(event: LambdaHttpEvent): Promise<LambdaHttpResult> {
  const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
  const rawPath = event.requestContext?.http?.path ?? event.rawPath ?? event.path ?? '/';
  const pathname = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;

  try {
    if (method === 'GET' && pathname === '/api/health') {
      return jsonResponse(200, { ok: true, name: 'so-many-fn-bots', version: '0.1.0' });
    }

    if (method === 'GET' && pathname === '/api/config') {
      const cognito = await cognitoConfig();
      return jsonResponse(200, {
        authMode: cognito ? 'cognito' : 'poc',
        uploadMode: 's3',
        ...(cognito
          ? {
              cognito: {
                domain: cognito.domain,
                clientId: cognito.clientId,
                region: cognito.region,
              },
            }
          : {}),
      });
    }

    const userId = await authenticate(event);

    if (method === 'GET' && pathname === '/api/matches') {
      const matches = await (await getStore()).list(userId);
      return jsonResponse(200, { matches });
    }

    if (method === 'GET' && pathname === '/api/opponents') {
      return jsonResponse(200, await (await getStore()).opponentReport(userId));
    }

    if (method === 'GET' && pathname === '/api/favorites') {
      return jsonResponse(200, { favorites: await (await getStore()).listFavorites(userId) });
    }

    if (method === 'POST' && pathname === '/api/favorites') {
      const body = parseJsonBody<{ playerId?: unknown; name?: unknown }>(event);
      const playerId = typeof body.playerId === 'string' ? body.playerId.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!playerId || !name || playerId.length > 200 || name.length > 120) {
        throw new LambdaHttpError(
          400,
          'BAD_FAVORITE',
          'Provide both a player ID (max 200 chars) and a username (max 120 chars).',
        );
      }
      const result = await (await getStore()).addFavorite(playerId, name, userId);
      return jsonResponse(result.created ? 201 : 200, result);
    }

    const favoriteRoute = /^\/api\/favorites\/([^/]+)$/.exec(pathname);
    if (favoriteRoute && method === 'DELETE') {
      const playerId = decodeURIComponent(favoriteRoute[1]);
      const removed = await (await getStore()).removeFavorite(playerId, userId);
      if (!removed) {
        throw new LambdaHttpError(404, 'FAVORITE_NOT_FOUND', 'That player is not in your favorites.');
      }
      return jsonResponse(200, { ok: true });
    }

    const matchRoute = /^\/api\/matches\/([^/]+)$/.exec(pathname);
    if (matchRoute) {
      const id = decodeURIComponent(matchRoute[1]);
      const store = await getStore();
      if (method === 'GET') {
        const match = await store.get(id, userId);
        if (!match) throw new LambdaHttpError(404, 'MATCH_NOT_FOUND', 'That match is not in your library.');
        return jsonResponse(200, { match });
      }
      if (method === 'DELETE') {
        const removed = await store.remove(id, userId);
        if (!removed) throw new LambdaHttpError(404, 'MATCH_NOT_FOUND', 'That match is not in your library.');
        return jsonResponse(200, { ok: true });
      }
    }

    if (method === 'POST' && pathname === '/api/uploads') {
      return await createPresignedUpload(event, userId);
    }
    if (method === 'POST' && pathname === '/api/uploads/complete') {
      return await completeUpload(event, userId);
    }

    throw new LambdaHttpError(404, 'NOT_FOUND', 'API route not found.');
  } catch (error) {
    if (error instanceof LambdaHttpError) {
      return jsonResponse(error.statusCode, { error: { code: error.code, message: error.message } });
    }
    console.error('[smfb] Unhandled Lambda error:', error);
    return jsonResponse(500, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong while processing the request. Check the Lambda logs for details.',
      },
    });
  }
}
