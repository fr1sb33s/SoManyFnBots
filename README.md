# So Many Fn Bots

**See who was really in your Fortnite lobby.** So Many Fn Bots is a local-first Fortnite replay analyzer: drop in `.replay` files and get a dark, fast analytics dashboard showing **bots versus real players** in every match, plus your placement, eliminations, match stats and the full player roster.

Everything is decoded on your machine. No account, no cloud, no telemetry, no replay data leaves the computer.

![So Many Fn Bots dashboard](docs/dashboard.png)

## What it does

- **Bots vs real players, front and centre.** Every match card has a two-colour lobby bar (cyan = real players, orange = bots) with counts and percentages. The dashboard rolls this up into an overall bot share.
- **Real vs bot eliminations.** Match cards show the owner's elimination count split into real players and bots (plus NPCs when present), and in team modes each teammate's own split. A custom robot badge of shame appears next to the count when a player only eliminated bots.
- **Match reports.** A dedicated page per match: placement / Victory Royale, lobby composition donut with a plain-language breakdown, your stats (eliminations, damage, accuracy, assists, materials, distance…), and a searchable roster split into **Real players** and **Bots** tabs. The real-player roster pins you first, then your teammates (highlighted with a Teammate badge), then everyone else by placement.
- **Frequent opponents.** The dashboard surfaces the real players you keep running into across matches, aggregated by player ID and with your teammates and bots excluded.
- **Who eliminated you.** Every non-victory match card and report names the player who eliminated you, with a device icon for real players (PC / console / mobile, Switch grouped with mobile) or a robot icon for bots/NPCs, plus the time of the elimination.
- **Device mix at a glance.** Every match card's upper-right corner counts all real players — you, your teammates and your opponents — by device group (console, PC and mobile, with Switch grouped with mobile), using the same icons.
- **FortniteTracker links.** Real-player names link to their FortniteTracker profile search in a new tab (for example `Agent Virtue` → `https://fortnitetracker.com/profile/search?q=Agent+Virtue`).
- **Favorites.** Add player IDs you care about (streamers, friends, rivals); the dashboard lists each favorite with its username and seen count, and matching matches are flagged with a star badge, lobby banner and highlighted roster row.
- **Auto-refresh.** Toggle **Auto-refresh** in the top toolbar to refresh the current page's data (matches, dashboard stats/opponents/favorites and open match reports) every minute, with a live per-second countdown to the next refresh; the setting is remembered in the browser.
- **Versioned uploads.** Every stored match records which upload version decoded it (`versions.txt`). Re-uploading a match decoded by an older version reparses it automatically and updates the record, so newly added fields are picked up without deleting it first.
- **Automatic import.** Mount Fortnite's Demos folder read-only and So Many Fn Bots polls it on a schedule, importing finished matches automatically while waiting for in-progress recordings to settle — and never touching or deleting source replays.
- **Frictionless import.** Drag and drop one or many `.replay` files anywhere on the window, or click **Import replays**. Uploads are processed one at a time with progress toasts. Duplicate matches are detected automatically and don't get added twice.
- **A library that stays yours.** Matches live in a local SQLite database at `data/so-many-fn-bots.db` (with a one-time import of any legacy `matches.json`). Search, filter victories, and delete matches you no longer want.
- **Polished, responsive UI.** Dark navy panels, lime accent, Figtree typeface, skeleton loaders, empty/error states, and a mobile layout down to 390 px wide.

| Lobby with bots | Mobile |
| --- | --- |
| ![Match report with bots and real players](docs/match-heavy-bots.png) | <img src="docs/mobile-dashboard.png" alt="So Many Fn Bots on a phone" width="260" /> |

## Requirements

- **Docker (recommended):** Docker Engine or Docker Desktop with Compose v2. The image bundles Node.js 22 and the .NET 10 runtime, so nothing else is needed on your machine.
- **Or run from source:** **Node.js ≥ 22.12** and npm (tested with Node 22.12.0, npm 10.9), plus the **.NET 10 SDK** for the C# replay decoder (tested with SDK 10.0.405).

No external database service is required — SQLite is embedded in the local server, and the library is a single file on disk.

## Quick start

### Docker (bundles Node.js 22 + .NET 10 runtime)

```bash
cp .env.example .env              # then edit FORTNITE_DEMOS_DIR to your Fortnite Demos folder
mkdir -p data                     # host folder for the library (already in the repo)
docker compose up -d --build      # build the image and start So Many Fn Bots
docker compose logs -f            # optional: follow the server logs
docker compose down               # stop So Many Fn Bots (your library stays in ./data)
```

Open **http://127.0.0.1:8787**, drop in a `.replay` file, and you're done. Your library lives in **`./data/so-many-fn-bots.db`** on the host, bind-mounted to `/app/data` inside the container. Because it is an ordinary host folder, it survives rebuilds, `docker compose down`, and even `docker compose down -v`. Delete `./data/` yourself if you ever want to erase it.

`compose.yaml` also bind-mounts `FORTNITE_DEMOS_DIR` (from `.env`) read-only at `/watch` and starts the automatic importer. Use the path format your Docker engine understands:

- **Docker running inside WSL / Linux:** `FORTNITE_DEMOS_DIR=/mnt/c/Users/YourName/AppData/Local/FortniteGame/Saved/Demos` (a Windows `C:/...` path is rejected by a Linux Docker daemon with `invalid volume specification`).
- **Docker Desktop invoked from Windows PowerShell:** `FORTNITE_DEMOS_DIR=C:/Users/YourName/AppData/Local/FortniteGame/Saved/Demos`.

If `.env` is missing, the watcher simply scans an empty `./data/demos` folder.

The folder (not a single file) is mounted because SQLite keeps `-wal`/`-shm` sidecar files next to `so-many-fn-bots.db`. On Linux, if the container cannot write to `./data`, make sure it is owned by UID 1000 (the image runs as the `node` user): `chown -R 1000:1000 data`.

Prefer plain Docker? The same image works without Compose:

```bash
docker build -t so-many-fn-bots .
docker run -d --name so-many-fn-bots \
  -p 127.0.0.1:8787:8787 \
  -v "$PWD/data:/app/data" \
  so-many-fn-bots
```

What's in the image:

- **Multi-stage build** — `mcr.microsoft.com/dotnet/sdk:10.0` compiles and publishes the C# decoder; `node:22-bookworm-slim` builds the server and web app; the runtime stage is `node:22-bookworm-slim` plus the **.NET 10 runtime** (installed with `dotnet-install.sh`; no SDK or build tools left behind), production-only `node_modules`, the compiled server, built web app and published decoder.
- **Non-root** — runs as the `node` user.
- **Healthcheck** — polls `/api/health`; `docker ps` shows `healthy` once ready.
- **Local by default** — inside the container the API listens on `0.0.0.0:8787` (required for Docker port publishing), but both `compose.yaml` and the command above publish it only to `127.0.0.1` on your machine. Keep that loopback binding to keep So Many Fn Bots local. To use a different host port, change the left side, e.g. `-p 127.0.0.1:9000:8787`.
- To pass extra settings, use `-e` with `docker run` or an `environment:` block in `compose.yaml`.

### From source (Node.js + .NET SDK)

```bash
npm install          # install server + web dependencies
npm run build        # build the C# decoder, server and web app
npm start            # serve So Many Fn Bots at http://127.0.0.1:8787
```

Open **http://127.0.0.1:8787**, drop in a `.replay` file, and you're done.

`npm run build` runs three steps:

1. `npm run build:parser` — `dotnet build parser/ReplayDecoder.csproj -c Release` → `parser/bin/Release/net10.0/ReplayDecoder.dll`
2. builds the Express server to `server/dist`
3. builds the React frontend to `web/dist`

The server spawns the decoder DLL through `dotnet` and looks for it automatically, in this order:

1. `SMFB_DOTNET` if set (full path to the executable)
2. `DOTNET_ROOT` if set and it contains `dotnet`
3. `~/.dotnet` (where the `dotnet-install.sh` script installs by default)
4. system-wide locations (`/usr/share/dotnet`, `/usr/local/share/dotnet`, `/usr/lib/dotnet`, `/opt/dotnet`; `Program Files\dotnet` on Windows)
5. `dotnet` on your `PATH`

So a normal SDK/runtime install needs no extra environment variables. The server logs the runtime it chose at startup and prints a warning if no .NET 10 runtime can be found. If `dotnet` lives somewhere unusual, set `SMFB_DOTNET` to its full path before `npm start`.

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

Drag any `.replay` file from that folder onto So Many Fn Bots, or click **Import replays** and pick one or more files. Limits: `.replay` files only, up to **250 MB** each.

What happens on import:

1. The file is stored temporarily under `<data dir>/uploads/`.
2. The C# decoder reads it into a trimmed JSON snapshot (schema v2).
3. The server hashes the file, analyses the snapshot and builds the match record.
4. The temporary upload is deleted — only the analysed match record is kept in the SQLite library `data/so-many-fn-bots.db`.
5. The UI updates immediately with a toast (or a readable error if the replay can't be decoded).

Each decoded match takes roughly 1–2 seconds on the sample replays. If the decoder hangs on a damaged or unsupported replay, So Many Fn Bots stops it after 30 seconds and reports an error, so the rest of a bulk import keeps going.

### How bots are counted

So Many Fn Bots separates the entries found in the decoded player data into three groups:

- **Real players** — entries where the replay's AI flag is false.
- **Bots** — entries where the AI flag is true **and** the player state carries a bot ID (`BotUniqueId`).
- **NPCs / special AI** — entries where the AI flag is true but there is no bot ID. Named guards, henchmen, bosses, companions and similar scripted characters land here; they are excluded from both real players and bots.

The AI flag is the game's own `IsBot` value. FortniteReplayReader reads the player state's `bIsABot` net field into `PlayerData.IsBot`, and the decoder writes it to each player as `isBot`. The flag alone is not enough to identify a lobby bot, because Fortnite also sets `bIsABot` on scripted NPCs; `BotUniqueId` (emitted as `botId`) is what separates a real AI bot from an NPC. Across the verified replays every `isBot` entry without a `botId` also had a custom name override and no placement, while every `isBot` entry with a `botId` had neither.

The headline **tracked** number is `realPlayers + bots`, and it never exceeds **100**:

- **NPCs are excluded.** They are reported separately as `lobby.npcs` and never inflate the bot count.
- **Overflow entries are excluded.** Lobby teams are numbered 3–102 (slots 1–2 are reserved), so entries with a higher team index are outside the lobby; they are reported in `lobby.overflow`. A final hard cap trims any remaining excess above 100 players, keeping the replay owner and real players ahead of bots.
- The match report calls out excluded NPCs and overflow entries, and notes any difference from the lobby size declared by the game state (`declaredMaxPlayers`).

Other honest details:

- **We only know who the replay includes.** If a participant never appears in the decoded player/team data, So Many Fn Bots cannot count them; it does not guess.
- **Nothing is invented.** Missing values are shown as `—`. If the stats event is absent (some older replays), eliminations fall back to the replay owner's reported kills and the stats tiles say data is unavailable. When both exist, the stats event's elimination count is used for the match result, which can differ by one from the raw player-state kill counter.
- **Playlist names are heuristic labels.** Fortnite doesn't ship a stable playlist dictionary in the replay; So Many Fn Bots maps common names such as `Playlist_Habanero_NoBuild_PunchBerry_Squads` → **Zero Build · Squads** and `Playlist_DefaultDuo` → **Battle Royale · Duos**. Unknown playlists are title-cased from their own tokens rather than guessed at.
- **Team size** is derived from the playlist name (Solo/Duos/Trios/Squads). The raw `teamSize` field in the game state was unreliable on recent replays, so it isn't displayed.
- **Timestamps** are shown as recorded in the replay (local recording time, no timezone offset).

### How eliminations are listed

Click the **Eliminations** tile on a match report to open a list of who the replay owner eliminated:

- **Source.** So Many Fn Bots uses the replay's elimination events and only lists finished eliminations (`knocked` is false). Knockdowns that were not finished and self-eliminations (storm, fall, disconnect) are excluded.
- **Who it was.** Each victim is resolved against the full decoded player list by player ID, bot ID, display name or custom name override, then labelled with the same rules as the lobby: **real player**, **bot** (AI flag plus bot ID) or **NPC**. If a named bot is not present in player data, its event name is kept.
- **Counts can differ by a finish.** Elimination events and the game's match-stats elimination counter occasionally disagree by one; the panel says so when the list length differs from the tile's reported eliminations.
- **Older imports.** Matches imported before schema v2 don't contain elimination events; the panel explains that the match needs to be deleted and re-imported to show them.

### Favorites

The dashboard's **Favorites** panel lets you save interesting player IDs (for example popular streamers) with a display username:

- **Stored by player ID, displayed by your username.** Favorites live in the SQLite `favorites` table (`player_id`, `name`, `created_at`). Adding the same ID again updates the username while keeping `created_at`.
- **Seen stats.** Each favorite shows `Not seen yet` or how many of your stored matches they appeared in (matched against tracked real players in `match_players.player_id`, never usernames) and when they were last seen.
- **Flags.** If a favorite is in a match, its card gets a star **Favorite** badge, the match report hero shows a favorites-in-lobby banner, and the roster marks that player's row with a **Favorite** badge/highlight.
- **Live updates.** Adding/removing a favorite refreshes the dashboard/query flags immediately; removing it clears those flags without touching match data.

### Frequent opponents

The dashboard's **Frequent opponents** panel lists the top five real players you have faced most often:

- **Aggregated by player ID, never by display name.** Two players with the same name stay separate, and a player who renames keeps counting as the same opponent; the most recently seen name is displayed.
- **Real players only.** Bots and NPCs are excluded using the same `IsBot` + bot-ID rules as the lobby.
- **Teammates excluded.** Anyone on the replay owner's team in a match is skipped for that match. If the same player is an opponent in another match, that encounter still counts.
- **One count per match.** A player who appears more than once in the same match's data counts once.
- **Older imports.** Matches stored before real-player IDs were saved are skipped rather than matched by name; the panel says how many older matches need to be deleted and re-imported to include them.

### Who eliminated you

Non-victory match cards and match reports show who eliminated the replay owner: display name, a small icon instead of a text role badge, and the elimination time. Real players get a device icon for their replay platform (PC = monitor, console = gamepad, mobile/Switch = phone) with a platform tooltip, falling back to a person icon if the platform is unknown; bots and NPCs get a robot icon.

- **Source.** So Many Fn Bots takes the last finished elimination event (`knocked` is false) where the replay owner is the victim, so a death before a reboot is replaced by the final elimination later in the match. Knockdowns and self-eliminations (storm, fall, disconnect) are ignored.
- **Victories stay clean.** If the owner finished first, the eliminator is hidden — even if the owner died earlier and was rebooted.
- **No player killer.** If no player was credited (environment or missing event), the report says no player eliminator was recorded. Matches imported before this feature don't have the field and show a re-import hint.
- **Classification.** The killer uses the same real/bot/NPC rules as the lobby; unresolved named bots keep their event name. Killer platform codes are stored in `eliminatedBy.platform`; matches decoded before this field fall back to the person icon for real killers (no device icon) until re-uploaded/reparsed.

### FortniteTracker links

Every real-player name in So Many Fn Bots links to `https://fortnitetracker.com/profile/search?q=<name>` and opens in a new tab with `rel="noopener noreferrer"`.

- Spaces are encoded as `+`, so **Agent Virtue** links to `https://fortnitetracker.com/profile/search?q=Agent+Virtue`.
- Linked names include the player who eliminated you, the replay owner, real players in the roster, real victims in the elimination log and frequent opponents on the dashboard.
- Bots and NPCs are not linked.

### Automatic import (watcher)

Setting `SMFB_WATCH_DIR` enables a built-in scheduled poller (no extra container or cron daemon needed). `compose.yaml` sets it to `/watch`, the read-only bind mount of Fortnite's Demos folder.

- **Read-only, never deletes.** Source replays are only opened for reading; the watcher never renames, modifies or deletes them, and Compose mounts `/watch` read-only. HTTP uploads still delete only their own temporary copies in `data/uploads/`.
- **In-progress recordings.** A `.replay` file is ignored until its size/mtime have been untouched for `SMFB_WATCH_SETTLE_MS` (default 30 s), so matches still being written by the game are not decoded halfway through. Empty files and non-`.replay` files are ignored.
- **State in SQLite.** Processed file paths, size, mtime, match ID, upload version, attempts and last error are stored in the `watch_files` table (schema v3). Unchanged files already imported at the current upload version are skipped without decoding again.
- **Re-imports.** If a file changes, or `versions.txt` is bumped, the file is decoded again and the stale-version reparse rule refreshes the match. Deleting a match in the UI does not delete its replay or make the watcher re-add an unchanged file.
- **Failures.** Partial/corrupt files and transient decode errors are recorded and retried with exponential backoff (starting at one scan interval, capped at one hour); a changed file resets the backoff. One bad file never blocks the rest of the folder.
- **Scan logs.** Every scan logs a summary by default, even when nothing changed or the folder is empty, e.g. `[watch] Scan: 12 replay files — 1 imported, 1 waiting for writes to settle, 10 unchanged`, alongside per-file import/reparse/error lines.

### Storage

- **Library database:** `<data dir>/so-many-fn-bots.db` (SQLite, WAL mode). Tables: `matches` (summary columns + JSON columns for playlist/build/lobby/result/owner/stats/teams/eliminations/elimination breakdown/device breakdown), `match_players` (one row per tracked player with indexed `player_id`, team and bot flag for fast opponent queries), `favorites` (saved player IDs/usernames), `watch_files` (watcher state) and `meta` (migration markers). `fingerprint` is unique; deleting a match cascades to its player rows.
- **Schema migrations:** tracked with `PRAGMA user_version` (currently v7, which added `matches.upload_version`, `watch_files`, `favorites`, `elimination_breakdown_json` and `device_breakdown_json`); an older server refuses to open a newer schema rather than corrupting it.
- **Legacy migration:** on first start, an existing `data/matches.json` (store version 1) is imported once into SQLite, preserving old records exactly (including fields that were absent at the time). The migration marker stops deleted matches from coming back on restart, and `matches.json` is left untouched as a backup. A malformed legacy file stops startup with a clear error instead of being silently ignored.
- **No replay or snapshot copies are kept yet:** uploaded `.replay` files are still decoded from `uploads/` and deleted; originals stay in Fortnite's Demos folder. New analysis fields can be backfilled for matches imported after the feature that introduced them by re-importing the original replay.

### Upload versions

- **`versions.txt`** in the repository root holds the current upload/analysis version (a positive integer; currently `7`). It is committed and copied into the Docker image; the server reads it at startup, logs it, and refuses to start if the file is missing or invalid.
- **When to bump:** increment the number in `versions.txt` whenever a new field is added to the stored match record or derived from the decoded data. That is separate from the SQLite storage schema version (`PRAGMA user_version`), which tracks table/column migrations.
- **Recording:** every decoded match stores `uploadVersion` both in the SQLite `matches.upload_version` column and in the match detail/summary API record.
- **Re-uploading:** if a replay matches an existing fingerprint and the stored `uploadVersion` differs from `versions.txt`, So Many Fn Bots re-decodes the upload, atomically replaces the existing record (players included) and returns it with `reparsed: true`. Re-uploading a current-version match still returns the duplicate response unchanged. Old records migrated from `matches.json` or schema v1 start at `uploadVersion: 0`, so their first re-upload refreshes them.

### Data & privacy

- The API binds to `127.0.0.1` by default and serves the web app from the same origin; the UI makes no external network requests on its own (fonts and icons are bundled). Real-player names are plain links to FortniteTracker search pages and only contact that site when you click them. In Docker the API listens on `0.0.0.0` only inside the container network, and `compose.yaml` publishes it to host `127.0.0.1` only.
- Your library is stored in **`data/so-many-fn-bots.db`** (SQLite, WAL mode) both from source and in Docker, where the host `./data` folder is bind-mounted to `/app/data`. It is easy to back up or inspect with any SQLite tool, and is not in git (only a `.gitkeep` placeholder is tracked). A legacy `data/matches.json` is left in place as a backup after the one-time migration.
- Deleting a match removes it from the library only. Your original `.replay` file is never modified or removed.
- Temporary uploads live in `data/uploads/` and are deleted after each import attempt.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Local port for the API / production server |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Bind address. Keep `127.0.0.1` from source; the container needs `0.0.0.0` and is published to host loopback instead |
| `SMFB_DATA_DIR` | `<repo>/data` (`/app/data` in Docker) | Where `so-many-fn-bots.db`, a legacy `matches.json` (migrated once) and temporary uploads live |
| `SMFB_DOTNET` | auto-detected | Full path to the `dotnet` executable; overrides the lookup described above |
| `SMFB_PARSER_DLL` | `parser/bin/Release/net10.0/ReplayDecoder.dll` | Override the decoder DLL path |
| `SMFB_DECODE_TIMEOUT_MS` | `30000` | Stop a decoder process that runs longer than this and report a decode error; the rest of the import queue continues |
| `SMFB_WATCH_DIR` | — (`/watch` in Docker when `compose.yaml` is used) | Folder polled for `.replay` files; unset disables automatic import |
| `SMFB_WATCH_INTERVAL_MS` | `60000` | How often the watcher scans `SMFB_WATCH_DIR` |
| `SMFB_WATCH_SETTLE_MS` | `30000` | A replay must be unchanged for this long before the watcher imports it (avoids in-progress games) |
| `DOTNET_ROOT` | — | Install root checked during `dotnet` lookup when set (`~/.dotnet` and system folders are checked even without it) |

The Docker image already sets `NODE_ENV=production`, `PORT=8787`, `HOST=0.0.0.0`, `SMFB_DATA_DIR=/app/data` and `DOTNET_ROOT=/usr/share/dotnet`. If you run the Vite dev server on a different API port, update the proxy target in `web/vite.config.ts` (or keep the API on `8787`).

## API reference

All routes return JSON. Errors have the shape `{ "error": { "code": "...", "message": "..." } }`.

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, name: "so-many-fn-bots", version }` |
| `GET` | `/api/matches` | `{ matches: MatchSummary[] }`, newest played match first |
| `GET` | `/api/matches/:id` | `{ match: MatchDetail }` — full record including `players`, `teams` and `eliminations` |
| `GET` | `/api/opponents` | `{ opponents: FrequentOpponent[], analyzedMatches, legacyMatches }` — most frequent real-player opponents across the library |
| `GET` | `/api/favorites` | `{ favorites: FavoritePlayer[] }` — saved player IDs with seen match count and last-seen match |
| `POST` | `/api/favorites` | JSON `{ playerId, name }`; adds or updates a favorite (`201`/`200` `{ favorite, created }`) |
| `DELETE` | `/api/favorites/:playerId` | Remove a favorite (`{ ok: true }`, or `404 FAVORITE_NOT_FOUND`) |
| `POST` | `/api/matches/import` | `multipart/form-data` with one `.replay` file in the `replay` field |
| `DELETE` | `/api/matches/:id` | `{ ok: true }` |

**Import responses**

- `201` `{ match: MatchSummary, duplicate: false }` — new match added
- `200` `{ match: MatchSummary, duplicate: false, reparsed: true }` — same match, but its stored upload version was stale; re-decoded and replaced with the current version
- `200` `{ match: MatchSummary, duplicate: true }` — already in the library at the current upload version (same game session, GUID, or file hash)
- `400` `INVALID_FILE_TYPE` / `NO_FILE` / `EMPTY_FILE` / `BAD_UPLOAD` — bad request
- `413` `FILE_TOO_LARGE` — over 250 MB
- `422` `DECODE_FAILED` — the decoder could not read that replay (message is shown in the UI)

`MatchSummary` contains `id`, `uploadVersion`, `eliminationBreakdown { owner { real, bots, npcs }, teammates[] }`, `deviceBreakdown { console, pc, mobile }`, `favoritePlayers` (when a favorite ID is in the match), `playedAt`, `durationMs`, `playlist { raw, label, mode, teamSize }`, `build { branch, release, platform }`, `lobby { tracked, realPlayers, bots, botShare, npcs, overflow, declaredMaxPlayers, declaredBots }`, `result { placement, eliminations, victory }`, `owner`, `eliminatedBy { name, kind, platform, time } | null` and `stats`. `MatchDetail` adds `players[]` (tracked real players and bots only, at most 100; real players carry their persistent `playerId`), `teams[]` (teams with at least one tracked player), `eliminations[]` (the replay owner's finished eliminations: `{ time, elapsedMs, victimName, victimKind }` with `victimKind` of `real`, `bot` or `npc`) and `parserLibraryVersion`. `FrequentOpponent` is `{ playerId, name, matches, lastSeen, lastMatchId }`, sorted by most matches first.

### Match identity

Each match gets a deterministic id (`m_` + 12 hex chars) derived from its fingerprint, which prefers the replay's `gameSessionId`, then its header `guid`, then the `sha256` of the file. Importing the same match again — even renamed or with different metadata — returns the existing record as a duplicate.

## Architecture

```
parser/   C# .NET 10 console app — FortniteReplayReader 3.2.1
          reads a .replay, writes a trimmed JSON snapshot to stdout
   │
server/   Express 5 + TypeScript (tsx in dev)
          spawns the decoder, analyses snapshots, SQLite store, REST API
   │
web/      React 19 + Vite 8 + React Router 7, hand-written CSS
          dashboard, match history, match report, import tray, drag & drop
```

- **`parser/Program.cs`** uses `FortniteReplayReader` in `ParseMode.Minimal` (event chunks + player/team/game state, no movement samples) for speed, and emits schema v2: `replay`, `stats`, `players`, `teams`, `eliminations`.
- **`server/src/analyze.ts`** is pure analysis: playlist labelling, owner/placement resolution, bot vs NPC classification, the 100-player lobby cap, per-team counts, owner/elimination breakdowns for owner and teammates, player device counts (console/PC/mobile, including the owner and teammates), who eliminated the owner, frequent-opponent aggregation, ordering, and never-invent-data rules.
- **`server/src/store.ts`** is a SQLite-backed store (`better-sqlite3`) at `data/so-many-fn-bots.db`: WAL journal, foreign keys with cascading deletes, indexed fingerprint lookup, normalised `match_players` for SQL opponent aggregation, schema versioning via `PRAGMA user_version`, and a one-time import of legacy `data/matches.json`.
- **`server/src/importer.ts`** shares decode → analyse → add/replace/dedupe logic between HTTP uploads and the watcher (the HTTP route still deletes only its temp upload).
- **`server/src/watcher.ts`** polls `SMFB_WATCH_DIR`, waits for file writes to settle, tracks state in SQLite, retries failures with backoff and never deletes or modifies replay files.
- **`server/src/app.ts`** wires the API, multer upload handling, temp-file cleanup, error mapping and SPA static serving.
- **`server/src/parser.ts`** resolves `dotnet` (explicit override, `DOTNET_ROOT`, `~/.dotnet`, system folders, `PATH`), spawns `dotnet <ReplayDecoder.dll> <replay>`, enforces a decode timeout, guards output size, and maps failures into readable messages without leaking host paths.
- **`server/src/index.ts`** bootstraps the store, app and optional `ReplayWatcher`, logs the upload version/decoder runtime/watched folder, and warns at startup if no .NET 10 runtime is available.
- **`web/src/lib/MatchesContext.tsx`** owns the match library, a sequential upload queue and the optional one-minute auto-refresh timer (persisted in `localStorage`); components under `web/src/components` and pages under `web/src/pages` render it.
- **`Dockerfile`** builds the decoder with the .NET 10 SDK, builds the server and web app with Node 22, then copies the output into a `node:22-bookworm-slim` runtime stage with the .NET 10 runtime added. **`compose.yaml`** runs it with the host `./data` folder bind-mounted to `/app/data`, a loopback-only published port and a healthcheck. **`.dockerignore`** keeps local data, fixtures and build output out of the build context.

## Testing

```bash
npm test             # 74 Vitest tests: playlist formatting, analysis rules, eliminations, elimination breakdowns, player devices, eliminator, opponents, favorites, upload versions + reparse, watcher, SQLite store + legacy migration, dotnet lookup, decode timeout, API
bash scripts/fetch-sample-replays.sh   # optional: download public replays into fixtures/
```

The test suite covers playlist label heuristics, release parsing, bot vs NPC classification (including NPCs outside the neutral team and mixed NPC/player teams), the 100-player cap, lobby/team counting, owner eliminations (knocks, self-eliminations, victim resolution and fallbacks), owner and teammate elimination breakdowns by real/bot/NPC, player device mapping and counting (owner + teammates + opponents), who eliminated the owner (last death after reboot, bot/NPC/real killers, self events and missing events), frequent opponents (ID-based aggregation, renaming, teammate and AI exclusion, per-match dedupe and legacy matches), favorites (create/update/delete, by-player-ID flags on summaries/details, seen counts), owner and placement fallbacks, deterministic ids, ordering, upload → analyse → dedupe → delete flows, re-upload reparsing on stale upload versions, upload version file parsing, watcher settling/version changes/error backoff/no source deletion, error handling, decoder timeout and JSON parsing, temp-file cleanup, SQLite persistence and reload, schema migrations, legacy `matches.json` migration (including malformed files and no resurrection after delete) and `dotnet` executable discovery.

The UI was also verified end-to-end in a headless browser: onboarding, auto-refresh toggle (immediate refresh, 60-second tick, per-second countdown, persisted on/off, live match report reload), importing real replays through the file picker, duplicate detection, invalid-file errors, drag-and-drop overlay and drop path, search and filters (including searching by eliminator and favorites), roster tabs and search (with owner, teammates pinned and badged first), the clickable eliminations panel (real/bot/NPC badges, mismatch note, legacy-match fallback, close button), the dashboard frequent-opponents panel (ID-aggregated rows, legacy note, mobile layout), favorites (add via dashboard, seen counts, card badge, report hero banner, roster highlight, removal), eliminator lines on non-victory cards and reports (hidden on victories, legacy/no-killer fallbacks, PC/console/mobile device icons for real killers, robot icons for bots/NPCs), elimination splits + bots-only robot badge + teammate elimination chips on cards, device-mix chips (all real players) in each card's upper-right corner, the robot brand mark/favicon, FortniteTracker links (exact `Agent+Virtue` URL, new-tab attributes, bots/NPCs unlinked), victory/no-bot match reports, delete flow, 404 pages, and no horizontal overflow at 390 px.

The container was built and checked with Docker Desktop (Docker Engine 29.10.2) with a host bind mount: `docker compose up -d --build` and plain `docker build`/`docker run`, healthcheck reaching `healthy`, all five sample replays imported inside the container, duplicate detection, invalid and broken upload responses, temp-upload cleanup, delete + restart persistence through `./data`, and a headless-browser run against the container (imports, 34/0 and 50/50 match cards, 50-row bots roster, zero external requests or console errors).

**Verified against real replays** (with FortniteReplayReader 3.2.1):

| Replay | Playlist label | Real players | Bots | Tracked | NPCs excluded | Overflow excluded | Owner result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `chapter5season5.replay` | Zero Build · Squads | 34 | 0 | 34 | 0 | 0 | #2, 8 eliminations |
| `client-17.40-full.replay` | Battle Royale · Duos | 100 | 0 | 100 | 63 | 0 | #1 Victory Royale |
| `chapter2season6_10.replay` | Battle Royale · Squads | 72 | 24 | 96 | 52 | 0 | #1 Victory Royale |
| `collectPickup.replay` | Arena · Duos | 92 | 0 | 92 | 0 | 0 | #10, 3 eliminations |
| `season11.11.replay` | Battle Royale · Duos | 50 | 50 | 100 | 0 | 0 | #1 Victory Royale |

Additional recent replays (Chapter 7 / `++Fortnite+Release-44.10`, Solo, Duos and Trios) were also verified: some declare 100 max players while containing 113–120 decoded entries, including 12–15 NPCs and up to 6 overflow entries. After filtering, every lobby tracked 98–100 players and never exceeded 100.

All counts satisfy `tracked = realPlayers + bots = players.length ≤ 100`, with `tracked + npcs + overflow` equal to the raw decoded player count.

## Limitations & notes

- **Replay-format coverage depends on FortniteReplayReader.** It handles current and older formats well (verified from the Chapter 2 Season 6 sample through Chapter 7 / `++Fortnite+Release-44.10` captures), but a future Fortnite patch can break decoding until the library updates. When that happens the UI shows the decoder's error message instead of failing silently, and the 30-second decode timeout stops a hung decoder so one bad file cannot block a bulk import.
- **Bot counts require both the AI flag and a bot ID.** Scripted NPCs and other special AI that are flagged `IsBot` but have no `BotUniqueId` are reported as NPCs and excluded. Lobby counts are capped at 100 players; overflow entries are reported separately and never counted.
- **No kill feed, map, storm or timeline yet.** `ParseMode.Minimal` was chosen to keep imports fast; richer event data would require a different parse mode and more storage.
- **Map data is usually absent** in replays, so So Many Fn Bots only shows a map when one is actually reported.
- **Single-user, local by design.** There is no authentication. Keep `HOST=127.0.0.1` when running from source, and in Docker keep the published port bound to `127.0.0.1` (the container's internal `0.0.0.0` is only reached through Docker's port mapping). Don't expose So Many Fn Bots on an untrusted network.
- **Docker footprint.** The image is about 600 MB because it carries both the Node.js 22 base and the .NET 10 runtime. The first build needs internet access for base images, NuGet and npm packages; So Many Fn Bots itself makes no outbound requests while running.

## Credits

- [FortniteReplayReader](https://github.com/Shiqan/FortniteReplayDecompressor) (MIT) by Shiqan and contributors — the C# replay decompressor/parser that does the heavy lifting.
- Sample replays used for verification come from the public test replays in that repository and other public sources; they are not redistributed here.
- [Figtree](https://fonts.google.com/specimen/Figtree) typeface (SIL Open Font License) via `@fontsource-variable/figtree`.
- Icons by [Lucide](https://lucide.dev) (ISC).
- Built with React, Vite, Express, multer and Vitest.

So Many Fn Bots is an unofficial project and is not affiliated with or endorsed by Epic Games. Fortnite is a trademark of Epic Games.
