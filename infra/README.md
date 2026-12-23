# So Many Fn Bots — AWS POC (Phase 1) infrastructure

This CDK app deploys the Phase 1 vertical slice from `features/aws-migration-plan.md`:

- DynamoDB table `so-many-fn-bots-poc` (`pk`/`sk`, on-demand)
- Private S3 replay staging bucket with 1-day lifecycle cleanup and CORS for presigned uploads
- Private S3 static website bucket deployed with the cloud-mode React build
- CloudFront distribution: static site at `/` (OAC, SPA deep-link fallback) and same-origin `/api/*` forwarded to the Lambda Function URL
- Lambda container image (`Dockerfile.lambda`): Node 22 + self-contained .NET 10 replay decoder
- Lambda Function URL with temporary `x-smfb-poc-key` shared-secret protection (also used through CloudFront `/api/*`)
- Monthly AWS Budget with optional email alerts (default $10)
- One-week CloudWatch log retention

The cloud frontend is built with `VITE_CLOUD_MODE=poc`: it shows a temporary access-key gate (the key is stored in the browser, never baked into the static bundle), sends `x-smfb-poc-key` with API calls, and imports replays through presigned S3 uploads. The default local build is unchanged and uses multipart uploads.

**POC only:** the table, bucket and logs use `RemovalPolicy.DESTROY`; the shared-secret header is not real auth (Cognito comes later). Local/self-hosted mode is unchanged and does not require any of this.

## Prerequisites

- AWS CLI profile `personal` configured for account `<AWS_ACCOUNT_ID>`, region `us-east-2` (home region for this account)
- Docker running locally (CDK builds the Lambda container image locally and pushes it to ECR)
- Node.js 22 + npm

All AWS commands below are meant to be run by you (no AWS credentials are needed by the app itself). If you change anything under `infra/`, run `npm run build` in `infra/` before deploy or destroy so the compiled CDK app is up to date.

## First deploy

From the repo root:

```bash
cd infra
npm install
npm run build

export CDK_DEFAULT_ACCOUNT=<AWS_ACCOUNT_ID>
export CDK_DEFAULT_REGION=us-east-2

npx cdk bootstrap aws://<AWS_ACCOUNT_ID>/us-east-2 --profile personal
```

Before deploying the stack, build the **cloud-mode** frontend (required because `WebDeployment` packages `web/dist`):

```bash
# from infra/
npm run build:web
# equivalently, from repo root: VITE_CLOUD_MODE=poc npm run build -w web
```

If `web/dist` is missing or was built in local mode, CDK synth fails with a clear message telling you to run this.

Choose a POC API key and keep it in your shell (stored in a password manager, not committed). Then deploy:

```bash
export SMFB_POC_API_KEY="$(openssl rand -hex 24)"
npx cdk deploy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2 \
  -c pocApiKey="$SMFB_POC_API_KEY" \
  -c budgetEmail="you@example.com" \
  -c budgetAmountUsd=10
```

`-c budgetEmail` and `-c budgetAmountUsd` are optional; the `account`/`region` context flags pin the stack to this account's home region (`us-east-2`). without `budgetEmail` the budget is created without email subscribers (you can add them in the AWS Budgets console or redeploy with the context flag). The deploy builds `Dockerfile.lambda` locally with Docker, pushes the image to ECR, and creates the stack. The first build downloads NuGet/npm packages and may take a few minutes.

Note the stack outputs:

- `AppUrl` — **CloudFront URL for the POC web app** (open this in a browser)
- `FunctionUrl` — direct base URL for the POC Lambda
- `TableName` — `so-many-fn-bots-poc`
- `StagingBucketName` — private staging bucket
- `WebBucketName` — private static site bucket

Open `AppUrl` and enter your `SMFB_POC_API_KEY` at the access-key gate. The browser can then load matches, favorites and opponents from same-origin `/api/*` and import replays through S3 presigned uploads. Use “Change access key” in the sidebar if you redeploy with a different key.

## Smoke test

From the repo root, using the same shell/key and a real `.replay` file:

```bash
SMFB_POC_URL="<FunctionUrl from cdk output>" \
SMFB_POC_API_KEY="$SMFB_POC_API_KEY" \
node scripts/poc-smoke.mjs /path/to/your/replay.replay
```

The script performs the exact POC flow:

1. `GET /api/health`
2. `POST /api/uploads` → presigned S3 PUT URL
3. Browser/Node uploads the replay directly to S3
4. `POST /api/uploads/complete` → Lambda downloads from S3, decodes it, writes to DynamoDB, deletes the staged object
5. `GET /api/matches` confirms the match is in the library

Manual API checks (the key is sent in the `x-smfb-poc-key` header):

```bash
curl -s "$SMFB_POC_URL/api/health"
curl -s -H "x-smfb-poc-key: $SMFB_POC_API_KEY" "$SMFB_POC_URL/api/matches"
curl -s -H "x-smfb-poc-key: $SMFB_POC_API_KEY" "$SMFB_POC_URL/api/matches/<match-id>"
```

Inspect the DynamoDB table yourself (items use the `poc` user partition while auth is not implemented):

```bash
AWS_PROFILE=personal aws dynamodb query \
  --region us-east-2 \
  --table-name so-many-fn-bots-poc \
  --key-condition-expression "pk = :pk AND begins_with(sk, :prefix)" \
  --expression-attribute-values '{":pk":{"S":"USER#poc"},":prefix":{"S":"MATCH#"}}'
```

## POC API routes

- `GET /api/health` — unauthenticated health check
- `GET /api/opponents`, `GET/POST /api/favorites`, `DELETE /api/favorites/:playerId`
- `POST /api/uploads` — body `{ "fileName": "match.replay" }`; returns presigned `uploadUrl`, `method`, `key`, `headers`
- `POST /api/uploads/complete` — body `{ "key": "...", "fileName": "match.replay" }`; decodes and returns the same `{ match, duplicate, reparsed? }` shape as the local import route
- `GET /api/matches`, `GET /api/matches/:id`, `DELETE /api/matches/:id`

All routes except `/api/health` require `x-smfb-poc-key`. In cloud mode the browser sends this header to same-origin `/api/*` on CloudFront; CloudFront forwards it to the Lambda Function URL.

## Teardown

```bash
cd infra
npx cdk destroy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2 \
  -c pocApiKey="$SMFB_POC_API_KEY"
```

This deletes the POC table, staging and web buckets, distribution, logs, budget and Lambda (POC stack uses destroy removal policies). It does not touch local data or SQLite legacy files. `cdk destroy` still synthesizes the app, so keep the cloud `web/dist` build in place (or rerun `npm run build:web`) and pass the same context flags.
