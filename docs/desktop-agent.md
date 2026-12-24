# Desktop auto-upload agent (`smfb-agent`)

The cloud deployment has a desktop companion that watches a player's Fortnite **Demos** folder and uploads finished `.replay` files to their own cloud library automatically — the same settle/retry behavior as the local Docker watcher, but using Google/Cognito auth and presigned S3 uploads.

- Source replays are **only read** — never renamed, modified, or deleted.
- The agent waits for a replay to stop changing before uploading (`--settle`, default 30 s).
- Files are uploaded through the existing `POST /api/uploads` → S3 presigned PUT → `POST /api/uploads/complete` flow, so decoding, dedupe, and per-user DynamoDB partitioning are unchanged.
- Unchanged files are skipped using local state in `~/.smfb/state.json` (override the folder with `SMFB_AGENT_HOME`).
- Failed uploads are retried with exponential backoff. `watch --once` makes it easy to invoke from cron or Windows Task Scheduler.

Local/self-hosted mode is unchanged: Docker Compose already runs the built-in local watcher against the read-only `/watch` mount.

## 1. Deploy the stack update first

The Cognito app client now also allows the loopback callback `http://localhost:53682/callback`, which the desktop login uses (OAuth authorization code + PKCE, no client secret).

```bash
# from the repo root
npm run deploy:cloud -- --profile personal
```

If you don't redeploy, `login` will redirect to Cognito and fail with a `redirect_mismatch` / invalid redirect URI error.

## 2. Build or run the agent

### Standalone executable (recommended for players)

```bash
npm install                 # if not already installed
npm run build:agent-exe     # emits dist-agent/smfb-agent (macOS/Linux) or dist-agent/smfb-agent.exe (Windows)
```

The standalone binary embeds Node 22 via Node SEA and bundles the agent with esbuild, so players do not need Node installed. Build on the OS you want to target (Windows builds `.exe`). Cross-building a `.exe` from WSL/Linux is possible for testing by pointing at a Windows Node binary:

```bash
npm run build:agent-exe -- --node-binary /path/to/node.exe --output dist-agent/smfb-agent.exe
```

Builds are unsigned; for public distribution, sign the Windows/macOS binaries in CI (Phase 4 CI item).

### From source (development / testing)

```bash
npm run agent -- login --api-url "https://<your-cloudfront-app-url>"
# or, after `npm run build`:
npm run agent:run -- status
```

## 3. Sign in

```bash
# Windows (PowerShell)
.\dist-agent\smfb-agent.exe login --api-url "https://<your-cloudfront-app-url>"

# Linux / WSL
./dist-agent/smfb-agent login --api-url "https://<your-cloudfront-app-url>"
```

The command opens your browser for Google sign-in and listens on `http://localhost:53682/callback`. The API URL is the `AppUrl` CloudFront output from the CDK deploy. Use `--no-browser` to print the URL instead of opening a browser automatically.

Tokens are stored in:

- Windows: `%USERPROFILE%\.smfb\credentials.json`
- Linux/macOS/WSL: `~/.smfb/credentials.json` (mode `0600`)

The access token refreshes automatically using the stored refresh token. If the refresh token expires or is revoked, run `login` again.

```bash
smfb-agent status   # show API URL, account, token expiry and watcher state
smfb-agent logout   # remove saved credentials from this machine
```

## 4. Watch your Fortnite Demos folder

Typical Fortnite folders:

- **Windows:** `C:\Users\<You>\AppData\Local\FortniteGame\Saved\Demos` (on Windows, `watch` uses this automatically if `--dir` is omitted)
- **WSL:** `/mnt/c/Users/<You>/AppData/Local/FortniteGame/Saved/Demos`

```bash
# Run continuously in the foreground (Ctrl+C to stop)
.\dist-agent\smfb-agent.exe watch --dir "C:\Users\<You>\AppData\Local\FortniteGame\Saved\Demos"

# WSL / Linux
./dist-agent/smfb-agent watch --dir "/mnt/c/Users/<You>/AppData/Local/FortniteGame/Saved/Demos"
```

Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `--dir <path>` | Windows Demos path; otherwise `SMFB_WATCH_DIR` or saved config | Folder to watch |
| `--interval <seconds>` | `60` | Poll interval |
| `--settle <seconds>` | `30` | File must be quiet this long before upload |
| `--once` | off | Scan once and exit (for cron / Task Scheduler) |
| `--api-url <url>` | saved on login or `SMFB_API_URL` | Cloud app URL |

Environment overrides: `SMFB_AGENT_HOME` (state/credentials directory), `SMFB_API_URL`, `SMFB_WATCH_DIR`.

## 5. Run detached in the background

Use `start` instead of `watch` to run the watcher detached from your terminal:

```bash
# starts a background process, writes ~/.smfb/agent.pid and logs to ~/.smfb/agent.log
smfb-agent start --dir "/mnt/c/Users/<You>/AppData/Local/FortniteGame/Saved/Demos"

smfb-agent status   # shows PID and log path while running
smfb-agent stop     # graceful SIGTERM, then SIGKILL after 5s if needed
```

The background process keeps running after you close the terminal (as long as the OS/WSL distro stays up) and is safe to start again later; `start` refuses to launch a second copy while one is running. Re-run `start` after a reboot, or install it with systemd/Windows Task Scheduler for boot persistence:

- **Windows:** create a Task Scheduler task that runs `smfb-agent.exe start ...` or `smfb-agent.exe watch ...` at logon.
- **Linux/WSL with systemd:** add a `~/.config/systemd/user/smfb-agent.service` whose `ExecStart` runs `smfb-agent watch --dir ...` directly (use `Type=simple`, `Restart=on-failure`; don't use `start` inside a unit), then `systemctl --user enable --now smfb-agent`.

The log file grows by one scan summary per interval; rotate/truncate `~/.smfb/agent.log` if desired. `status` also warns about stale PID files and `stop` cleans them up.

## 6. Run it on a schedule (cron / Task Scheduler)

`watch --once` performs one scan, respects the same settle/retry state, and exits. It exits non-zero when a new upload/decode failure occurred, so a scheduler can show a failed run; retries still back off using the saved state.

**Windows Task Scheduler (every 5 minutes):**

- Program: `C:\path\to\smfb-agent.exe`
- Arguments: `watch --once --dir "C:\Users\<You>\AppData\Local\FortniteGame\Saved\Demos"`
- Start in: the folder containing the exe (not required, but keeps relative paths predictable)
- Run whether the user is logged on or not only works if credentials are in that user's profile (`%USERPROFILE%\.smfb`); otherwise run only when logged on.

Or create a task that runs `smfb-agent.exe watch --dir ...` at logon to keep it running continuously.

**Linux / WSL cron (every 5 minutes):**

```cron
*/5 * * * * /path/to/smfb-agent watch --once --dir "/mnt/c/Users/<You>/AppData/Local/FortniteGame/Saved/Demos" >> "$HOME/.smfb/agent.log" 2>&1
```

Run `login` as the same user that runs the cron/Task Scheduler job so it can read `~/.smfb/credentials.json`.

## Upload limits and behavior

- 250 MB replay limit (enforced by the Lambda after upload).
- Presigned S3 URLs expire after 15 minutes; the agent requests a fresh one for each file.
- The agent only sees `.replay` files and ignores zero-byte or still-being-written files.
- Uploading a duplicate match returns "already in your cloud library" from the API and marks the file known locally.
- Re-running `watch` after a restart does not re-upload files already recorded as imported.
- The Lambda stages the upload in S3, decodes it, writes to the signed-in user's `USER#<cognito-sub>` DynamoDB partition, and deletes the staged object; the agent never deletes the original replay.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `redirect_mismatch` / invalid redirect URI after Google sign-in | Redeploy the stack so the Cognito app client includes `http://localhost:53682/callback`. |
| `Port 53682 is already in use` | Close the other login attempt/browser callback and retry. |
| `Not signed in` or `Could not refresh your sign-in` | Run `login` again (refresh tokens can expire/be revoked, e.g. after long inactivity). |
| `That API URL is not a Google-enabled cloud deployment` | Use the CloudFront `AppUrl` stack output, not the local `http://127.0.0.1:8787` URL. |
| Uploads fail for one replay | Check the message; corrupt replays are retried with backoff until fixed or removed, and never deleted by the agent. |
