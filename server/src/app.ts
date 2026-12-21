import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { buildMatch, toSummary } from './analyze.js';
import { ReplayDecodeError, type ReplayDecoder } from './parser.js';
import type { MatchStore } from './store.js';
import type { ImportResult, MatchDetail, MatchSummary } from './types.js';

export const MAX_REPLAY_BYTES = 250 * 1024 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface AppDeps {
  store: MatchStore;
  decoder: ReplayDecoder;
  dataDir: string;
  /** Current upload/analysis version from versions.txt. */
  uploadVersion: number;
  /** Built frontend (web/dist). Optional in tests / API-only mode. */
  webDist?: string;
}

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

const asyncHandler =
  (handler: AsyncHandler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, next).catch(next);
  };

function sanitizeFileName(original: string | undefined): string {
  const base = path.basename(original ?? 'replay.replay');
  // Strip control characters and limit length; keep it purely for display.
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || 'replay.replay').slice(0, 180);
}

function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function createApp({ store, decoder, dataDir, uploadVersion, webDist }: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const uploadsDir = path.join(dataDir, 'uploads');
  mkdirSync(uploadsDir, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadsDir,
      filename: (_req, _file, cb) => cb(null, `${randomUUID()}.replay`),
    }),
    limits: { fileSize: MAX_REPLAY_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (path.extname(file.originalname).toLowerCase() !== '.replay') {
        cb(new HttpError(400, 'INVALID_FILE_TYPE', 'Only Fortnite .replay files can be imported.'));
        return;
      }
      cb(null, true);
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'droplens', version: '0.1.0' });
  });

  app.get('/api/matches', (_req, res) => {
    res.json({ matches: store.list() });
  });

  app.get('/api/opponents', (_req, res) => {
    res.json(store.opponentReport());
  });

  app.get('/api/matches/:id', (req, res, next) => {
    const match = store.get(req.params.id);
    if (!match) {
      next(new HttpError(404, 'MATCH_NOT_FOUND', 'That match is not in your library.'));
      return;
    }
    res.json({ match });
  });

  app.delete(
    '/api/matches/:id',
    asyncHandler(async (req, res, next) => {
      const id = String(req.params.id);
      const removed = await store.remove(id);
      if (!removed) {
        next(new HttpError(404, 'MATCH_NOT_FOUND', 'That match is not in your library.'));
        return;
      }
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/matches/import',
    (req, res, next) => {
      upload.single('replay')(req, res, (error: unknown) => {
        if (!error) {
          next();
          return;
        }
        if (error instanceof multer.MulterError) {
          if (error.code === 'LIMIT_FILE_SIZE') {
            next(
              new HttpError(
                413,
                'FILE_TOO_LARGE',
                `That replay is larger than the ${formatBytes(MAX_REPLAY_BYTES)} limit.`,
              ),
            );
            return;
          }
          if (error.code === 'LIMIT_UNEXPECTED_FILE') {
            next(new HttpError(400, 'BAD_UPLOAD', 'Attach one .replay file in the "replay" field.'));
            return;
          }
          next(new HttpError(400, 'BAD_UPLOAD', error.message));
          return;
        }
        next(error);
      });
    },
    asyncHandler(async (req, res, next) => {
      const file = req.file;
      if (!file) {
        next(new HttpError(400, 'NO_FILE', 'No replay was attached. Use the "replay" form field.'));
        return;
      }

      const tempPath = file.path;
      try {
        const info = await stat(tempPath);
        if (info.size === 0) {
          throw new HttpError(400, 'EMPTY_FILE', 'That replay file is empty.');
        }

        const payload = await decoder.decode(tempPath);
        const fileHash = await hashFile(tempPath);
        const detail = buildMatch(payload, {
          sourceFile: sanitizeFileName(file.originalname),
          fileHash,
          now: new Date().toISOString(),
          uploadVersion,
        });

        const existing = store.findByFingerprint(detail.fingerprint);
        if (existing) {
          if (existing.uploadVersion !== uploadVersion) {
            await store.replace(existing.id, detail);
            const result: ImportResult = { match: toSummary(detail), duplicate: false, reparsed: true };
            res.status(200).json(result);
            return;
          }
          const result: ImportResult = { match: toSummary(existing), duplicate: true };
          res.status(200).json(result);
          return;
        }

        await store.add(detail);
        const result: ImportResult = { match: toSummary(detail), duplicate: false };
        res.status(201).json(result);
      } catch (error) {
        if (error instanceof ReplayDecodeError) {
          throw new HttpError(422, 'DECODE_FAILED', error.message);
        }
        throw error;
      } finally {
        await rm(tempPath, { force: true }).catch(() => undefined);
      }
    }),
  );

  // Unknown API routes stay JSON.
  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404, 'NOT_FOUND', 'API route not found.'));
  });

  // Serve the built frontend when it exists (production / `npm start`).
  const indexHtml = webDist ? path.join(webDist, 'index.html') : undefined;
  if (webDist && indexHtml && existsSync(indexHtml)) {
    app.use(express.static(webDist, { index: false }));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  } else if (webDist) {
    app.get('/', (_req, res) => {
      res
        .status(503)
        .type('text/plain')
        .send('DropLens API is running, but the web app has not been built yet. Run "npm run build" or use "npm run dev".');
    });
  }

  // Central error handler.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }

    if (error instanceof multer.MulterError) {
      res.status(400).json({ error: { code: 'BAD_UPLOAD', message: error.message } });
      return;
    }

    // Malformed JSON bodies from express.json().
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON.' } });
      return;
    }

    console.error('[droplens] Unhandled error:', error);
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the local server. Check the terminal for details.' },
    });
  });

  return app;
}
