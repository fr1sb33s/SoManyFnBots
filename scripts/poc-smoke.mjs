#!/usr/bin/env node
// Smoke-tests the Phase 1 AWS POC: presign -> S3 upload -> Lambda decode -> DynamoDB.
//
// Usage:
//   SMFB_POC_URL="https://<id>.lambda-url.us-east-2.on.aws/" \
//   SMFB_POC_API_KEY="<your POC key>" \
//   node scripts/poc-smoke.mjs /path/to/replay.replay
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const replayPath = process.argv[2];
const base = (process.env.SMFB_POC_URL ?? '').replace(/\/+$/, '');
const apiKey = process.env.SMFB_POC_API_KEY ?? '';

if (!replayPath || !base || !apiKey) {
  console.error('Usage: SMFB_POC_URL=... SMFB_POC_API_KEY=... node scripts/poc-smoke.mjs <file.replay>');
  process.exit(2);
}

async function call(method, route, body, auth = true) {
  const headers = {};
  if (auth) headers['x-smfb-poc-key'] = apiKey;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    throw new Error(`${method} ${route} failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`);
  }
  return parsed;
}

const fileName = path.basename(replayPath);
const bytes = await readFile(replayPath);
console.log(`Replay: ${fileName} (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);

const health = await call('GET', '/api/health', undefined, false);
console.log('Health:', health);

const presigned = await call('POST', '/api/uploads', { fileName });
console.log('Presigned S3 key:', presigned.key);

const upload = await fetch(presigned.uploadUrl, {
  method: presigned.method,
  headers: presigned.headers,
  body: bytes,
});
if (!upload.ok) {
  throw new Error(`S3 upload failed (${upload.status}): ${await upload.text()}`);
}
console.log('Uploaded replay to S3');

const started = Date.now();
const result = await call('POST', '/api/uploads/complete', { key: presigned.key, fileName });
console.log(`Decoded in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log('Import result:', {
  id: result.match.id,
  duplicate: result.duplicate,
  reparsed: result.reparsed ?? false,
  playlist: result.match.playlist.label,
  realPlayers: result.match.lobby.realPlayers,
  bots: result.match.lobby.bots,
  uploadVersion: result.match.uploadVersion,
});

const list = await call('GET', '/api/matches');
console.log(`Library matches: ${list.matches.length}; imported match present: ${list.matches.some((m) => m.id === result.match.id)}`);
