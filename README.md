# DropLens

**See who was really in your Fortnite lobby.** DropLens is a local-first Fortnite replay analyzer: drop in `.replay` files and get a dark, fast analytics dashboard showing **bots versus real players** in every match, plus your placement, eliminations, match stats and the full player roster.

Everything is decoded on your machine. No account, no cloud, no telemetry, no replay data leaves the computer.

![DropLens dashboard](docs/dashboard.png)

## What it does

- **Bots vs real players, front and centre.** Every match card has a two-colour lobby bar (cyan = real players, orange = bots) with counts and percentages. The dashboard rolls this up into an overall bot share.
- **Match reports.** A dedicated page per match: placement / Victory Royale, lobby composition donut with a plain-language breakdown, your stats (eliminations, damage, accuracy, assists, materials, distance…), and a searchable roster split into **Real players** and **Bots** tabs.
- **Frictionless import.** Drag and drop one or many `.replay` files anywhere on the window, or click **Import replays**. Uploads are processed one at a time with progress toasts. Duplicate matches are detected automatically and don't get added twice.
- **A library that stays yours.** Matches live in a readable JSON file in `data/matches.json`. Search, filter victories or bot-containing lobbies, and delete matches you no longer want.
- **Polished, responsive UI.** Dark navy panels, lime accent, Figtree typeface, skeleton loaders, empty/error states, and a mobile layout down to 390 px wide.

| Lobby with bots | Mobile |
| --- | --- |
| ![Match report with bots and real players](docs/match-heavy-bots.png) | <img src="docs/mobile-dashboard.png" alt="DropLens on a phone" width="260" /> |

## Requirements

- **Node.js ≥ 22.12** and npm (tested with Node 22.12.0, npm 10.9)
- **.NET 10 SDK** — needed to build and run the C# replay decoder (tested with SDK 10.0.405)

No database or other services are required.

## Quick start

```bash
npm install          # install server + web dependencies
npm run build        # build the C# decoder, server and web app
npm start            # serve DropLens at http://127.0.0.1:8787
```

Open **http://127.0.0.1:8787**, drop in a `.replay` file, and you're done.

`npm run build` runs three steps:

1. `npm run build:parser` — `dotnet build parser/ReplayDecoder.csproj -c Release` → `parser/bin/Release/net10.0/ReplayDecoder.dll`
2. builds the Express server to `server/dist`
3. builds the React frontend to `web/dist`

The server spawns the decoder DLL through `dotnet`. If `dotnet` is not on your `PATH`, set `DOTNET_ROOT` (the server will use `<DOTNET_ROOT>/dotnet`) or `DROPLENS_DOTNET` to the full path of the `dotnet` executable before `npm start`.

### Development

```bash
npm run build:parser   # once, and again only if you edit parser/Program.cs
npm run dev            # API on :8787 + Vite dev server on :5173
```

Open **http://localhost:5173**. Vite proxies `/api` to the local API server. You can also run the halves separately with `npm run dev:server` and `npm run dev:web`.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API (watch mode) + Vite dev server together |
| `npm run build` | Parser + server + web production build |
| `npm run build:parser` | Build only the C# decoder |
| `npm start` | Serve the production build on `127.0.0.1:8787` |
| `npm test` | Server unit + API tests (Vitest) |
| `npm run typecheck` | TypeScript checks for server and web |

## Importing your replays

Fortnite stores recent replays in its **Demos** folder:

- **Windows:** `%LOCALAPPDATA%\FortniteGame\Saved\Demos`
- **macOS:** `~/Library/Application Support/Epic/FortniteGame/Saved/Demos`

Drag any `.replay` file from that folder onto DropLens, or click **Import replays** and pick one or more files. Limits: `.replay` files only, up to **250 MB** each.

What happens on import:

1. The file is stored temporarily under `<data dir>/uploads/`.
2. The C# decoder reads it into a trimmed JSON snapshot (schema v1).
3. The server hashes the file, analyses the snapshot and builds the match record.
4. The temporary upload is deleted — only the decoded JSON is kept in `data/matches.json`.
5. The UI updates immediately with a toast (or a readable error if the replay can't be decoded).

Each decoded match takes roughly 1–2 seconds on the sample replays.

### How bots are counted

A participant is counted as a **bot** when the replay marks their player state as AI-controlled (`PlayerData.IsBot` in FortniteReplayReader). Everyone else whose data appears in the replay counts as a **real player**. The headline **tracked** number is the participants found in the decoded player data.

A few honest details:

- **Special AI characters count too.** In the public Chapter 2 Season 6 test replay, 148 participants are present in player data while the game state declares a 100-player lobby — 76 are flagged as AI. Some PvE-style characters (for example NPC guards) are flagged like bots. The match report shows a note whenever the declared lobby size and tracked participant count differ.
- **We only know who the replay includes.** If a participant never appears in the decoded player/team data, DropLens cannot count them; it does not guess.
- **Nothing is invented.** Missing values are shown as `—`. If the stats event is absent (some older replays), eliminations fall back to the replay owner's reported kills and the stats tiles say data is unavailable. When both exist, the stats event's elimination count is used for the match result, which can differ by one from the raw player-state kill counter.
- **Playlist names are heuristic labels.** Fortnite doesn't ship a stable playlist dictionary in the replay; DropLens maps common names such as `Playlist_Habanero_NoBuild_PunchBerry_Squads` → **Zero Build · Squads** and `Playlist_DefaultDuo` → **Battle Royale · Duos**. Unknown playlists are title-cased from their own tokens rather than guessed at.
- **Team size** is derived from the playlist name (Solo/Duos/Trios/Squads). The raw `teamSize` field in the game state was unreliable on recent replays, so it isn't displayed.
- **Timestamps** are shown as recorded in the replay (local recording time, no timezone offset).

### Data & privacy

- The API binds to `127.0.0.1` only and serves the web app from the same origin; the UI makes no external network requests.
- Your library is stored in **`data/matches.json`** (git-ignored). Back it up or inspect it freely.
- Deleting a match removes it from the library only. Your original `.replay` file is never modified or removed.
- Temporary uploads live in `data/uploads/` and are deleted after each import attempt.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Local port for the API / production server |
| `HOST` | `127.0.0.1` | Bind address (keep it on localhost) |
| `DROPLENS_DATA_DIR` | `<repo>/data` | Where `matches.json` and temporary uploads live |
| `DROPLENS_DOTNET` | `dotnet` (or `$DOTNET_ROOT/dotnet`) | Path to the `dotnet` executable |
| `DROPLENS_PARSER_DLL` | `parser/bin/Release/net10.0/ReplayDecoder.dll` | Override the decoder DLL path |
| `DOTNET_ROOT` | — | Honoured to locate `dotnet` when it isn't on `PATH` |

If you run the Vite dev server on a different API port, update the proxy target in `web/vite.config.ts` (or keep the API on `8787`).

## API reference

All routes return JSON. Errors have the shape `{ "error": { "code": "...", "message": "..." } }`.

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, name: "droplens", version }` |
| `GET` | `/api/matches` | `{ matches: MatchSummary[] }`, newest played match first |
| `GET` | `/api/matches/:id` | `{ match: MatchDetail }` — full record including `players` and `teams` |
| `POST` | `/api/matches/import` | `multipart/form-data` with one `.replay` file in the `replay` field |
| `DELETE` | `/api/matches/:id` | `{ ok: true }` |

**Import responses**

- `201` `{ match: MatchSummary, duplicate: false }` — new match added
- `200` `{ match: MatchSummary, duplicate: true }` — already in the library (same game session, GUID, or file hash)
- `400` `INVALID_FILE_TYPE` / `NO_FILE` / `EMPTY_FILE` / `BAD_UPLOAD` — bad request
- `413` `FILE_TOO_LARGE` — over 250 MB
- `422` `DECODE_FAILED` — the decoder could not read that replay (message is shown in the UI)

`MatchSummary` contains `id`, `playedAt`, `durationMs`, `playlist { raw, label, mode, teamSize }`, `build { branch, release, platform }`, `lobby { tracked, realPlayers, bots, botShare, declaredMaxPlayers, declaredBots }`, `result { placement, eliminations, victory }`, `owner` and `stats`. `MatchDetail` adds `players[]`, `teams[]` and `parserLibraryVersion`.

### Match identity

Each match gets a deterministic id (`m_` + 12 hex chars) derived from its fingerprint, which prefers the replay's `gameSessionId`, then its header `guid`, then the `sha256` of the file. Importing the same match again — even renamed or with different metadata — returns the existing record as a duplicate.

## Architecture

```
parser/   C# .NET 10 console app — FortniteReplayReader 3.2.0
          reads a .replay, writes a trimmed JSON snapshot to stdout
   │
server/   Express 5 + TypeScript (tsx in dev)
          spawns the decoder, analyses snapshots, JSON-file store, REST API
   │
web/      React 19 + Vite 8 + React Router 7, hand-written CSS
          dashboard, match history, match report, import tray, drag & drop
```

- **`parser/Program.cs`** uses `FortniteReplayReader` in `ParseMode.Minimal` (event chunks + player/team/game state, no movement samples) for speed, and emits schema v1: `replay`, `stats`, `players`, `teams`.
- **`server/src/analyze.ts`** is pure analysis: playlist labelling, owner/placement resolution, lobby breakdown, per-team counts, ordering, and never-invent-data rules.
- **`server/src/store.ts`** keeps matches in memory and persists atomically (temp file + rename) to `data/matches.json`, serialising concurrent writes.
- **`server/src/app.ts`** wires the API, multer upload handling, temp-file cleanup, error mapping and SPA static serving.
- **`server/src/parser.ts`** spawns `dotnet <ReplayDecoder.dll> <replay>`, guards output size, and maps failures into readable messages without leaking host paths.
- **`web/src/lib/MatchesContext.tsx`** owns the match library and a sequential upload queue; components under `web/src/components` and pages under `web/src/pages` render it.

## Testing

```bash
npm test             # 28 Vitest tests: playlist formatting, analysis rules, API + store
bash scripts/fetch-sample-replays.sh   # optional: download public replays into fixtures/
```

The test suite covers playlist label heuristics, release parsing, lobby/team counting, owner and placement fallbacks, deterministic ids, ordering, upload → analyse → dedupe → delete flows, error handling, temp-file cleanup and persistence.

The UI was also verified end-to-end in a headless browser: onboarding, importing real replays through the file picker, duplicate detection, invalid-file errors, drag-and-drop overlay and drop path, search and filters, roster tabs and search, victory/no-bot match reports, delete flow, 404 pages, and no horizontal overflow at 390 px.

**Verified against real replays** (with FortniteReplayReader 3.2.0):

| Replay | Playlist label | Real players | Bots | Tracked | Owner result |
| --- | --- | ---: | ---: | ---: | --- |
| `chapter5season5.replay` | Zero Build · Squads | 34 | 0 | 34 | #2, 8 eliminations |
| `client-17.40-full.replay` | Battle Royale · Duos | 100 | 63 | 163 | #1 Victory Royale |
| `chapter2season6_10.replay` | Battle Royale · Squads | 72 | 76 | 148 | #1 Victory Royale |
| `collectPickup.replay` | Arena · Duos | 92 | 0 | 92 | #10, 3 eliminations |
| `season11.11.replay` | Battle Royale · Duos | 50 | 50 | 100 | #1 Victory Royale |

## Limitations & notes

- **Replay-format coverage depends on FortniteReplayReader.** It handles current and older formats well (the newest replay tested is from the Chapter 5 Season 5 / `++Fortnite+Release-32.00` era), but a future Fortnite patch can break decoding until the library updates. When that happens the UI shows the decoder's error message instead of failing silently.
- **Bot counts reflect the game's AI flag**, including special AI-controlled characters, as explained above. Treat the numbers as "AI-flagged participants in this replay".
- **No kill feed, map, storm or timeline yet.** `ParseMode.Minimal` was chosen to keep imports fast; richer event data would require a different parse mode and more storage.
- **Map data is usually absent** in replays, so DropLens only shows a map when one is actually reported.
- **Single-user, local by design.** There is no authentication. Don't set `HOST=0.0.0.0` on an untrusted network.

## Credits

- [FortniteReplayReader](https://github.com/Shiqan/FortniteReplayDecompressor) (MIT) by Shiqan and contributors — the C# replay decompressor/parser that does the heavy lifting.
- Sample replays used for verification come from the public test replays in that repository and other public sources; they are not redistributed here.
- [Figtree](https://fonts.google.com/specimen/Figtree) typeface (SIL Open Font License) via `@fontsource-variable/figtree`.
- Icons by [Lucide](https://lucide.dev) (ISC).
- Built with React, Vite, Express, multer and Vitest.

DropLens is an unofficial project and is not affiliated with or endorsed by Epic Games. Fortnite is a trademark of Epic Games.
