import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { importReplayFile } from './importer.js';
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
    res.json({ ok: true, name: 'so-many-fn-bots', version: '0.1.0' });
  });

  app.get('/api/config', (_req, res) => {
    res.json({ authMode: 'local', uploadMode: 'multipart' });
  });

  app.get(
    '/api/matches',
    asyncHandler(async (_req, res) => {
      res.json({ matches: await store.list() });
    }),
  );

  app.get(
    '/api/opponents',
    asyncHandler(async (_req, res) => {
      res.json(await store.opponentReport());
    }),
  );

  app.get(
    '/api/favorites',
    asyncHandler(async (_req, res) => {
      res.json({ favorites: await store.listFavorites() });
    }),
  );

  app.post(
    '/api/favorites',
    asyncHandler(async (req, res, next) => {
      const body = req.body as { playerId?: unknown; name?: unknown } | undefined;
      const playerId = typeof body?.playerId === 'string' ? body.playerId.trim() : '';
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!playerId || !name || playerId.length > 200 || name.length > 120) {
        next(
          new HttpError(
            400,
            'BAD_FAVORITE',
            'Provide both a player ID (max 200 chars) and a username (max 120 chars).',
          ),
        );
        return;
      }
      const result = await store.addFavorite(playerId, name);
      res.status(result.created ? 201 : 200).json(result);
    }),
  );

  app.delete(
    '/api/favorites/:playerId',
    asyncHandler(async (req, res, next) => {
      const removed = await store.removeFavorite(String(req.params.playerId));
      if (!removed) {
        next(new HttpError(404, 'FAVORITE_NOT_FOUND', 'That player is not in your favorites.'));
        return;
      }
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/matches/:id',
    asyncHandler(async (req, res, next) => {
      const match = await store.get(String(req.params.id));
      if (!match) {
        next(new HttpError(404, 'MATCH_NOT_FOUND', 'That match is not in your library.'));
        return;
      }
      res.json({ match });
    }),
  );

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

        const result: ImportResult = await importReplayFile({
          store,
          decoder,
          uploadVersion,
          filePath: tempPath,
          originalName: file.originalname,
        });
        res.status(result.duplicate || result.reparsed ? 200 : 201).json(result);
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
        .send('So Many Fn Bots API is running, but the web app has not been built yet. Run "npm run build" or use "npm run dev".');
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

    console.error('[smfb] Unhandled error:', error);
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the local server. Check the terminal for details.' },
    });
  });

  return app;
}
