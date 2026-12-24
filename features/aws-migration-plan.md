# AWS Migration & Subscription Plan

**Status:** Phases 1–3 deployed and verified on AWS (Google-only Cognito auth, uploads, sign-out, cloud seed); desktop auto-upload agent implemented — awaiting stack update/live verification  
**Last updated:** 2026-12-23  
**Baseline commit:** `732d58c` (DynamoDB store)

## 1. Goal

Turn So Many Fn Bots from a local-first single-user tool into a multi-user, subscription-based service on AWS while keeping the local development experience and decoding quality intact.

Target customer flow:

1. User signs in (Google or email/password via Cognito).
2. User uploads a Fortnite `.replay` from the browser (or eventually syncs replays to S3).
3. The replay is decoded on AWS and stored in DynamoDB under that user's partition.
4. The React app (static on S3 + CloudFront) shows the existing dashboard, match cards, rosters, eliminations, devices, favorites and opponents.
5. A monthly subscription gates access/quotas.

## 1a. First-Class Local Mode (Non-Negotiable)

So Many Fn Bots must remain **fully usable locally with no AWS account, no AWS credentials and no internet dependency**. AWS is an additional deployment target, not a replacement for local/self-hosted mode. Every phase must preserve both deployment modes:

| Concern | Local / self-hosted mode | AWS cloud mode |
|---|---|---|
| Startup | `docker compose up -d --build` (or `npm start` against a local DynamoDB endpoint) | CDK-deployed stack |
| Compute | Long-running Express server in Node | Lambda container image |
| Database | DynamoDB Local container (`./data/dynamodb`), or any local DynamoDB-compatible endpoint | Real AWS DynamoDB table (same `MatchStore` code) |
| Frontend | Served by the Express server | Static build on S3 + CloudFront |
| Replay upload | Multipart form upload → `data/uploads/` temp file | Presigned S3 upload |
| Decoder | Local child process (`dotnet ReplayDecoder.dll`) | Same decoder inside the Lambda container |
| Watcher | Local filesystem folder poller | S3 events (optional/later) |
| Auth | No login; default `SMFB_USER_ID=local` namespace | Cognito JWT → `sub` as `userId` |
| Legacy data | One-time `data/so-many-fn-bots.db` SQLite import on first start | Not used in cloud runtime |
| Billing | None | Optional subscription/billing layer |

Guiding rules:

- Keep AWS-specific code behind interfaces/adapters (storage, uploads, watcher, auth, runtime entrypoint) so local mode does not require AWS SDK credentials or cloud resources.
- Local mode may use Docker Compose for DynamoDB Local; it must never require an AWS account, paid service, domain name or internet access at runtime.
- Do not remove the existing local multipart upload route or filesystem watcher just because the cloud path uses S3/Lambda; both modes can coexist.
- `SMFB_USER_ID` (no auth) is allowed **only** in local/dev mode; cloud mode must require Cognito authentication.
- Any feature that is cloud-only (for example S3-event auto-import) must degrade cleanly offline (local mode keeps manual uploads/watcher; no broken buttons or hidden assumptions).
- Add local-mode regression coverage for every phase; the existing local e2e suite is a release gate.

## 2. Current State

Completed:

- **DynamoDB match library** (`server/src/store.ts`) replaces SQLite at runtime.
  - Single table, `pk`/`sk` string keys, on-demand billing, auto-created locally.
  - Every item lives in a user partition: `pk = USER#<userId>`.
  - Sort keys:
    - `MATCH#<id>` — match summary + internal `realPlayerIds`, `hasOwner`, `legacyPlayers`
    - `MATCHDETAIL#<id>` — players, teams, eliminations, parser library version
    - `FAVORITE#<playerId>` — saved favorite player
    - `WATCH#<path>` — automatic folder watcher state
    - `META#<key>` — per-user migration markers
  - Match IDs are deterministic from the replay fingerprint, so fingerprint lookup is a direct `GetItem`; summaries and details are separate items to avoid read amplification.
- **Multi-user-ready store API:** every store method accepts an optional trailing `userId`; the HTTP API currently uses `SMFB_USER_ID` (default `local`) because there is no auth yet.
- **Local DynamoDB:** `compose.yaml` has an `amazon/dynamodb-local` service on `127.0.0.1:8000` with persistent data under `./data/dynamodb`; the app service points at `http://dynamodb:8000`.
- **Legacy SQLite migration:** on first start, an existing `data/so-many-fn-bots.db` is imported once (matches, players, favorites, watcher state) into the default user partition and marked `META#LEGACY_SQLITE_MIGRATED`. The SQLite file is read-only and left as a backup.
- **Tests:** 72 Vitest tests pass. Store tests run against an in-process `dynalite` DynamoDB-compatible server (`server/test/dynamo-helper.ts`), so `npm test` needs no Docker, Java, or AWS credentials. Existing UI e2e suite passes against a local DynamoDB-compatible endpoint.
- **Runtime still local-shaped:**
  - Express 5 API serves the built React app.
  - Uploads use multer → temporary `data/uploads/` → spawns `dotnet ReplayDecoder.dll` as a child process.
  - `SMFB_WATCH_DIR` is a local filesystem poller.
  - `better-sqlite3` remains a dependency for the one-time SQLite import.
  - No authentication; `SMFB_USER_ID` is only a namespace, not a security boundary.
  - `versions.txt` is `7`; bump it whenever a stored/decoded field changes.

## 3. Target AWS Architecture

```
Browser (React SPA on S3, served through CloudFront)
   │
   ├─ CloudFront default behavior ──▶ private S3 static bucket (OAC)
   │                                  SPA fallback: 403/404 → /index.html
   │
   ├─ CloudFront /api/* ──▶ API Gateway HTTP API (or Function URL)
   │                           │
   │                           ├─ Cognito JWT authorizer (Google / email login)
   │                           └─ Lambda (container image: Node 22 + .NET 10 + parser DLL)
   │                                  │
   │                                  ├─ DynamoDB single table (on-demand)
   │                                  └─ S3 replay staging bucket (presigned uploads)
   │
   └─ Direct browser upload ──▶ presigned S3 PUT/POST (no 6 MB Lambda payload limit)

Cognito User Pool (Essentials, Google social + email/password)
   └─ OAuth 2.0 authorization code + PKCE; access token sent as Bearer token to /api/*
```

Key decisions:

- **Two supported modes, one codebase:** local/self-hosted mode stays first-class (see §1a); AWS mode is an additive deployment target using the same `analyze.ts`, `MatchStore`, decoder and frontend.
- **Same-domain frontend/API:** CloudFront routes `/api/*` to the API and everything else to S3. This keeps the frontend's existing relative `/api/...` calls and avoids CORS.
- **Cognito `sub` = `userId`:** never use email or display name as the partition key; users can change emails/names and identities can be linked later.
- **No SQLite in the cloud path:** DynamoDB is the only database. Legacy SQLite import is a local/upgrade convenience only.
- **No replay retention:** uploaded replays are staged in S3 for decoding, then deleted (plus a short lifecycle expiry rule as a safety net).
- **Infrastructure as code from the first AWS resource:** use **AWS CDK in TypeScript** unless a different tool is preferred. CDK aligns with the existing TypeScript codebase and can define S3, CloudFront, Cognito, API Gateway/Function URL, Lambda container, IAM, DynamoDB, alarms and budgets in one stack.
- **One primary AWS region** for Lambda, DynamoDB, S3 staging and SES; CloudFront is global. Keep all resources in the same region to avoid transfer costs/latency.
- **Dev/stage/prod separation:** at minimum one dev stack and one prod stack (separate AWS accounts or stack prefixes) before taking payments.

## 4. Phased Roadmap

### Phase 0 — DynamoDB conversion (done, `732d58c`)

- [x] Replace SQLite `MatchStore` with async DynamoDB store.
- [x] Partition by `USER#<userId>` from the start.
- [x] Add DynamoDB Local service to `compose.yaml` and env configuration.
- [x] Auto-import legacy `data/so-many-fn-bots.db` once.
- [x] Update API/importer/watcher/tests/README.
- [x] Verify migration against the existing local library and run UI e2e against a local DynamoDB-compatible endpoint.

### Phase 1 — S3 → Lambda → DynamoDB vertical slice (POC code ready, awaiting deploy)

Goal: prove upload + decode + persistence on real AWS with real replays before moving all routes/frontend.

- [x] Create CDK project (`infra/`, `SmfbPocStack`) and POC dev stack.
- [x] Provision DynamoDB table `so-many-fn-bots-poc` through IaC (on-demand; Lambda uses `autoCreateTable: false`).
- [x] Provision S3 replay staging bucket: block public access, encryption, TLS-only policy, 1-day lifecycle cleanup, presigned-upload CORS.
- [x] Build Lambda container image (`Dockerfile.lambda`):
  - Node 22 Lambda base image + self-contained linux-x64 .NET 10 decoder executable (invariant globalization) + server analysis code.
  - Handler (`server/src/lambda.ts`) downloads replay from S3 into `/tmp`, runs decoder, writes summary/detail items to DynamoDB through `MatchStore`, deletes the staged object.
  - Function URL with CORS; 2048 MB memory, 120 s timeout, 1024 MB `/tmp`; IAM table read/write + staging bucket object permissions.
- [x] Add a separate direct upload path for POC cloud mode:
  - `POST /api/uploads` returns a short-lived presigned S3 upload target.
  - Browser/client uploads `.replay` directly to S3 (bypasses Lambda/API Gateway 6–10 MB payload limit).
  - `POST /api/uploads/complete` triggers synchronous decode and returns the existing `ImportResult` shape.
  - **Existing multipart local route and local `uploads/` temp-file cleanup remain untouched** for local/self-hosted mode.
- [x] Set AWS Budget `smfb-poc-monthly` ($10 default, optional email recipients at 50/80/100% actual + 100% forecasted) and one-week log retention.
- [x] Add `infra/README.md` runbook (all AWS commands run by the user with `--profile personal`).
- [ ] Run `cdk bootstrap` / `cdk deploy` in `<AWS_ACCOUNT_ID>` / `us-east-2` and smoke-test with real replays (new import, duplicate, stale reparse, decode failure, delete).
- [ ] Tune Lambda memory/timeout based on real replay timings; add Lambda error/throttle CloudWatch alarm if desired.
- [ ] Decide on S3-event watcher replacement:
  - Likely upload prefix + S3 event notification → decoder Lambda; retry/DLQ via SQS/EventBridge or DynamoDB state.
  - Manual upload is sufficient for the first cloud milestone; folder watcher cannot read the user's local Demos folder from AWS.

POC implementation files: `infra/` (CDK app), `Dockerfile.lambda`, `server/src/lambda.ts`, `infra/README.md`.

### Phase 2 — Serverless API and static frontend (done, deployed and verified)

- [x] Port all Express routes to Lambda while keeping the existing long-running Express server as the local runtime (same route/response contracts):
  - `GET /api/health`
  - `GET /api/matches`, `GET /api/matches/:id`, `DELETE /api/matches/:id`
  - `GET /api/opponents`
  - `GET/POST/DELETE /api/favorites`
  - Import/upload endpoints per Phase 1.
- [x] Keep local-only runtime assumptions out of the cloud handler without deleting them from local mode:
  - Cloud handler: no disk uploads, no local watcher, no SQLite auto-migration; `versions.txt` bundled in image or supplied via env.
  - Local server: retains disk uploads, local watcher, SQLite auto-migration and local `versions.txt` path.
  - `versions.txt` copied into the image and supplied as `SMFB_UPLOAD_VERSION`.
- [x] Deploy web build (`web/dist`) to private S3 behind CloudFront with OAC and SPA fallback (CloudFront Function rewrites extension-less routes to `/index.html`).
- [x] Configure CloudFront `/api/*` behavior to the Lambda Function URL (same-origin, CACHING_DISABLED, ALL_VIEWER_EXCEPT_HOST_HEADER) so the frontend's relative `/api/...` calls work unchanged.
- [x] POC cloud frontend (originally `VITE_CLOUD_MODE=poc`; since replaced by runtime `/api/config` in Phase 3): access-key gate, key header on API calls, presigned S3 upload flow; local build kept multipart uploads and no gate.
- [x] Redeploy dev stack and run full e2e against the CloudFront `AppUrl`: access-key gate, upload replay via presigned S3, Lambda decode to DynamoDB, and list/detail rendering verified.
- [ ] Add ACM certificate + Route 53 (or external DNS) when a domain is chosen; HTTPS only. (CloudFront default HTTPS works for POC; custom domain later.)
- [x] Add structured CloudWatch logging with short retention (one-week log group on Lambda); avoid logging replay contents or tokens.
- [x] Replace the temporary shared-key gate with Cognito (Phase 3 code ready; deployed stack updated on next deploy).

### Phase 3 — Cognito authentication and real multi-user (Google-only, deployed and verified)

- [x] Create Cognito User Pool (Essentials default; free up to 10,000 MAU/month), hosted UI domain (`smfb-poc-<account>`), and public SPA app client (authorization code + PKCE, no client secret, refresh token only in explicit auth flows).
- [x] Configure **Google** as the only identity provider (subject to user request); app client `SupportedIdentityProviders: [Google]`; Google client_id/client_secret referenced from AWS Secrets Manager secret `google-oauth-client` via dynamic reference (no secrets in CDK/template); optional `-c googleSecretVersion=<version-id>` forces refresh after rotation. Email/password and extra providers deferred.
- [ ] Add email/SES branding and MFA policy later if native accounts are ever added (Google-only POC has no Cognito emails or SMS).
- [x] Add JWT validation in the Lambda (`aws-jwt-verify` CognitoJwtVerifier, access token, user pool + app client audience) and pass `sub` as `userId` to every `MatchStore` call, including `importReplayFile`.
- [x] User-scope S3 staging prefixes (`uploads/<userSub>/...`) and validate upload keys on complete; all matches/favorites/opponents/deletes filter by `sub`; never trust client-supplied userId.
- [x] Frontend Google OAuth authorization-code + PKCE flow (`startGoogleLogin`, `/auth/callback` token exchange, refresh, `Authorization: Bearer` API header, sign-out); AuthGate replaces POC key gate; runtime config from public `GET /api/config`. Cloud frontend uses runtime config so the same static bundle works locally and in AWS.
- [x] Cognito client ID resolved from SSM parameter (`/smfb-poc/cognito-client-id`) because callback URLs depend on the CloudFront domain (avoids a CloudFormation dependency cycle); Lambda has a narrowly scoped `ssm:GetParameter` policy.
- [x] One-time local DynamoDB → cloud seed helper (`npm run seed:cloud -- --profile personal --target-user <cognito-sub> [--apply]`) copies matches/details/favorites and rewrites `pk`/`userId` to the Cognito `sub` (idempotent, dry-run by default; documented in `infra/README.md`).
- [x] One-command deploy wrapper (`npm run deploy:cloud -- --profile personal` / `scripts/deploy-cloud.sh`) preflights toolchain/Docker/AWS credentials, verifies the target account, auto-pins the current Google secret version, preserves budget settings, rebuilds all artifacts, and runs `cdk deploy`.
- [x] Deploy stack and verify Google login → callback → app, uploads, delete, and sign-out (verified via CloudFront AppUrl).
- [ ] Verify two Google users are isolated end-to-end (store/API isolation covered by tests).
- [x] Local dev auth strategy: local Express `/api/config` returns `authMode: local`, `uploadMode: multipart`; local mode remains auth-free with `SMFB_USER_ID=local` (Cognito-local/LocalStack optional later).

### Phase 3b — Desktop auto-upload agent (`smfb-agent`)

Goal: give cloud users the same automatic folder watcher experience as the local Docker watcher, without requiring AWS credentials or running Docker.

- [x] Google/Cognito OAuth authorization-code + PKCE loopback login (`http://localhost:53682/callback`) with refresh tokens stored locally (`~/.smfb/credentials.json`, mode 0600); Cognito app client callback URL added in CDK.
- [x] CLI commands `login`, `logout`, `status`, `watch` (Node built-ins only; `runCli` requires no AWS SDK).
- [x] Remote watcher reuses presigned S3 upload → decode API, waits for files to settle, persists per-file state in `~/.smfb/state.json`, retries failures with exponential backoff, never modifies/deletes source replays; supports `--once` for cron/Task Scheduler.
- [x] Background mode: `start`/`stop`/`status` manage a detached watcher with PID file and `~/.smfb/agent.log`; duplicate starts refused and stale PIDs handled.
- [x] Standalone executable build (`npm run build:agent-exe`: esbuild bundle + Node 22 SEA + postject) for Windows `.exe` and macOS/Linux binaries.
- [ ] Deploy updated stack (loopback callback URL) and verify real Google desktop login + auto-upload from a Fortnite Demos folder.
- [ ] Add CI packaging/signing for Windows/macOS/Linux executables and optional installer helpers (Task Scheduler/systemd/launchd).
- [ ] Live verification: repeated scans skip unchanged files, corrupt replay retries, `--once` cron mode works against CloudFront.

### Phase 4 — Subscription, hardening, and operations

- [ ] Pick billing provider (likely Stripe) and plan model (monthly subscription, trial, limits on uploads/matches).
- [ ] Add billing/entitlement service (webhook → DynamoDB user/subscription record); enforce quotas/limits in API/Lambda.
- [ ] Add API rate limiting / WAF if publicly exposed; abuse protection for uploads and replay decoding.
- [ ] DynamoDB point-in-time recovery/backups; S3 versioning/lifecycle review; restore runbook.
- [ ] CI/CD (GitHub Actions or similar): typecheck, tests, build container, deploy dev/prod via CDK; never commit secrets. Include the local-mode e2e suite as a required check so the AWS path never regresses self-hosted use.
- [ ] Observability: CloudWatch alarms (Lambda errors/throttles, API 5xx, DynamoDB throttles, budget alarms).
- [ ] Privacy/terms: replay deletion policy, user data export/delete, log retention, data residency decisions.
- [ ] Consider account/plan admin view across users (separate admin partition/table; current user-partition design is intentionally per-user).

## 5. Cost Estimate (early stage, before subscriptions)

Prices are approximate, US East (N. Virginia), excluding taxes; verify current AWS pricing before purchase.

| Component | Estimated monthly cost | Notes |
|---|---:|---|
| S3 static + replay staging | ~$0.05–$0.25 | Egress through CloudFront; lifecycle deletes staged replays |
| CloudFront | $0–$1 | Free tier typically covers 1 TB egress + 10M requests/month |
| API Gateway / Function URL | ~$0 | Negligible at personal/early-subscriber scale |
| Lambda decoder + API | $0–$1 | Always-free 1M requests + 400k GB-seconds/month; decoding occasional replays stays tiny |
| DynamoDB on-demand | $0–$0.50 | Personal library well within free/usage costs; no provisioned capacity |
| ECR container image | ~$0.05–$0.15 | Image registry storage (~0.5–1 GB) |
| **Cognito** | **$0 up to 10,000 MAU** | Essentials default $0.015/MAU after 10k; Lite $0.0055/MAU (10k–100k), $0.0046 over 100k; Google/Apple social counts in 10k, enterprise SAML/OIDC has separate 50 free MAU then $0.015 |
| SES (verification/password emails) | ~$0–$1 | ~$0.10 per 1,000 emails after allowances; avoid SMS MFA |
| CloudWatch Logs | pennies | Set short retention |
| Route 53 + domain (optional) | ~$0.50/mo + ~$10–15/yr | Only when custom domain is added |
| **Total** | **~$0–$2/month early** | Before paying subscribers; add Stripe fees when monetizing |

Cost guardrails: AWS Budgets alert, CloudWatch billing alarm, no NAT Gateway, no idle EC2/Lightsail unless chosen as an interim host, S3 lifecycle expiry on replay staging, short CloudWatch log retention, avoid SMS MFA.

## 6. Important Technical Notes / Decisions

- **Replay upload size:** Lambda synchronous payload limit is 6 MB (Function URL/Lambda invoke) and API Gateway 10 MB, while replays can be up to 250 MB and real files are often tens to hundreds of MB. Presigned S3 upload is mandatory for the cloud path.
- **Decoder:** Lambda needs a custom container image with the .NET 10 runtime and compiled `ReplayDecoder.dll`; it spawns `dotnet` as a child process. `/tmp` is writable (default 512 MB, can increase up to 10 GB with extra cost). Verify memory/timeouts with the largest real replays before broad rollout.
- **`better-sqlite3`:** retained for the one-time legacy SQLite migration in the shared server code; cloud runtime should not need or execute the migration path (consider making it conditional/removing from the container later).
- **DynamoDB table creation:** local development auto-creates the table; production should create it in IaC and disable runtime auto-create for least-privilege IAM.
- **Upload versioning:** `versions.txt` remains the analysis/stored-field version. Bump it when stored/decoded fields change; old matches reparse on re-upload or watcher re-scan. Cloud imports must embed/read the current version.
- **Favorites/opponents:** computed from match items (`realPlayerIds` on summary; players in detail) rather than SQL joins. If library sizes grow, revisit with GSIs or compact precomputed aggregate items.
- **Watcher in cloud:** filesystem watcher is local-only. Cloud auto-import would be S3 upload prefix + event notification; manual browser upload is the simpler first step.
- **No replay retention:** current design deletes temporary uploads; S3 staging must likewise delete successfully decoded and failed uploads after a short period.
- **Auth pricing details:** Cognito free tier is per AWS account/organization and does not expire after 12 months; Essentials is default for new pools, can switch tiers later. Use `sub` as user key.
- **Local mode is permanent:** local/self-hosted operation (Docker Compose app + DynamoDB Local, or source + local DynamoDB endpoint) is a supported first-class mode, not a migration stopgap. AWS-specific dependencies stay behind adapters/config; local mode never requires AWS credentials, an AWS account, or a public domain.
- **Vendor lock-in note:** DynamoDB/Lambda/S3/Cognito selected intentionally for AWS path; keep pure analysis in `server/src/analyze.ts` and store boundaries clean so local/self-hosted mode can continue.

## 7. Open Questions / Decisions for Future Sessions

- [ ] Confirm IaC tool: **AWS CDK (TypeScript)** vs SAM vs Terraform.
- [ ] Choose primary AWS region and account layout (dev/prod separate accounts vs stacks).
- [ ] Decide domain name / Route 53 vs existing registrar DNS.
- [ ] Confirm upload UX: presigned upload + polling/status vs S3 event-driven job with status; decide if local multipart route stays for self-hosting.
- [ ] Decide whether to add S3-event auto-import early or defer watcher parity until after launch.
- [ ] Choose Cognito tier (start Essentials free; evaluate Lite when approaching 10k MAU) and allowed providers (Google + email first? Apple later?).
- [ ] Decide account-linking behavior between Google and email/password identities.
- [ ] Choose billing provider/subscription plans and free-tier limits.
- [ ] Decide whether `better-sqlite3` legacy migration ships in the cloud image or remains local-only.
- [ ] Decide how the frontend selects cloud vs local upload mode (server capability endpoint vs build-time env), while keeping identical UI behavior for users.

## 8. Verification Checklist per Phase

**Local mode regression (run every phase)**
- [ ] `docker compose up -d --build` with no AWS credentials works: import via multipart upload, list/detail, favorites, opponents, delete, watcher scan and legacy SQLite migration.
- [ ] Local UI e2e suite passes against the local Express + DynamoDB Local stack.
- [ ] Local mode makes no AWS network calls; no Cognito/CloudFront/S3 requirement leaks into local startup.

**Phase 1 Lambda smoke test**
- [ ] Import a small/old replay and a large current replay; verify tracked real/bot/NPC counts and all match fields.
- [ ] Verify duplicate upload returns duplicate; bump `versions.txt` and verify stale reparse path.
- [ ] Verify corrupt replay returns a readable error and cleans staged object/temp files.
- [ ] Confirm IAM only allows required table/bucket actions.
- [ ] Confirm Budgets/alarm fires in a test or is configured.

**Phase 2 API/frontend**
- [ ] Existing UI e2e flows against CloudFront URL: dashboard, matches, detail, favorites, opponents, upload, delete, mobile 390 px.
- [ ] No console errors, no unexpected external requests, HTTPS and SPA deep-link reload work.
- [ ] Direct `/api/*` calls without proper auth fail once Cognito is enabled.

**Phase 3 auth**
- [ ] Google sign-in works end-to-end in cloud mode (email/password providers deferred).
- [ ] Two users see only their own matches/favorites/opponents and cannot access each other by ID.
- [ ] Token expiry/refresh works; API rejects invalid/expired/foreign-audience tokens.
- [ ] Upload/delete endpoints are user-scoped; no userId accepted from untrusted input.
- [ ] Local mode still starts and works without Cognito; it uses the explicit local user namespace only in non-cloud mode.

## 9. Relevant Repo Files & Commands

- `server/src/store.ts` — DynamoDB single-table `MatchStore`
- `server/src/legacy-sqlite.ts` — one-time legacy SQLite reader
- `server/src/app.ts` — Express routes (currently local/container server)
- `server/src/watcher.ts` — local filesystem watcher using DynamoDB `WATCH#` state
- `server/src/importer.ts` — decode → analyze → add/replace/dedupe
- `server/test/dynamo-helper.ts` — dynalite in-process test server
- `compose.yaml` — app + `amazon/dynamodb-local` local dev stack
- `Dockerfile` — multi-stage Node 22 + .NET 10 runtime image
- `versions.txt` — current upload/analysis version (`7`)
- `README.md` — current local-first docs and configuration table

Local dev commands:

```bash
docker compose up -d --build     # app + DynamoDB Local (data in ./data/dynamodb)
npm test                         # 72 tests, dynalite; no Docker/Java required
npm run typecheck
npm run build
```

Useful environment variables (current):

- `SMFB_DYNAMODB_ENDPOINT` — DynamoDB Local endpoint (unset for real AWS)
- `SMFB_DYNAMODB_TABLE` — default `so-many-fn-bots`
- `SMFB_DYNAMODB_REGION` — default `AWS_REGION` or `us-east-1`
- `SMFB_USER_ID` — default `local`; temporary namespace, not auth
- Existing `SMFB_DATA_DIR`, `SMFB_WATCH_*`, `SMFB_DOTNET`, `SMFB_PARSER_DLL`, `SMFB_DECODE_TIMEOUT_MS` remain for local runtime.
