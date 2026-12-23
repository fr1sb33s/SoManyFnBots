# So Many Fn Bots — AWS POC infrastructure

This CDK app deploys the AWS POC described in `features/aws-migration-plan.md`:

- DynamoDB table `so-many-fn-bots-poc` (`pk`/`sk`, on-demand)
- Private S3 replay staging bucket with 1-day lifecycle cleanup and CORS for presigned uploads
- Private S3 static website bucket deployed with the React build
- CloudFront distribution: static site at `/` (OAC, SPA deep-link fallback) and same-origin `/api/*` forwarded to the Lambda Function URL
- Cognito User Pool + hosted UI domain + Google-only app client (OAuth authorization code + PKCE)
- Lambda container image (`Dockerfile.lambda`): Node 22 + self-contained .NET 10 replay decoder; verifies Cognito access tokens and namespaces all data by the Google user's Cognito `sub`
- Monthly AWS Budget with optional email alerts (default $10)
- One-week CloudWatch log retention

**POC only:** the stack uses `RemovalPolicy.DESTROY` for the table, buckets, logs and user pool. The Google OAuth client secret lives in **AWS Secrets Manager** and is referenced by dynamic reference (never in the CDK template/repo). Local/self-hosted mode is unchanged and does not require any of this.

## Prerequisites

- AWS CLI profile `personal` configured for account `<AWS_ACCOUNT_ID>`, region `us-east-2` (home region)
- Docker running locally (CDK builds the Lambda container image locally and pushes it to ECR)
- Node.js 22 + npm
- Google OAuth Web application client configured with:
  - **Authorized JavaScript origins:** `https://smfb-poc-<AWS_ACCOUNT_ID>.auth.us-east-2.amazoncognito.com`
  - **Authorized redirect URIs:** `https://smfb-poc-<AWS_ACCOUNT_ID>.auth.us-east-2.amazoncognito.com/oauth2/idpresponse`
  - If you use a different Cognito domain prefix via `-c cognitoDomainPrefix=...`, update the Google redirect URI to match.
- Google account added as a test user while the OAuth consent screen is in Testing (or publish the app)

All AWS commands below are meant to be run by you. If you change anything under `infra/`, run `npm run build` in `infra/` before deploy or destroy.

## Secret (one-time setup)

The Cognito Google identity provider reads two top-level keys from AWS Secrets Manager secret **`smfb-poc/google-oauth`** in `us-east-2`:

```json
{"client_id":"<google-client-id>","client_secret":"<google-client-secret>"}
```

Create it locally with hidden prompts (do not paste secrets into chat/commits):

```bash
umask 077
read -rp "Google client ID: " GOOGLE_CLIENT_ID
read -rsp "Google client secret: " GOOGLE_CLIENT_SECRET
echo
cat > /tmp/smfb-google-oauth.json <<JSON
{"client_id":"$GOOGLE_CLIENT_ID","client_secret":"$GOOGLE_CLIENT_SECRET"}
JSON
unset GOOGLE_CLIENT_SECRET
AWS_PROFILE=personal aws secretsmanager create-secret \
  --region us-east-2 \
  --name smfb-poc/google-oauth \
  --description "Google OAuth client for So Many Fn Bots POC" \
  --secret-string file:///tmp/smfb-google-oauth.json
rm -f /tmp/smfb-google-oauth.json
```

If the secret already exists, use `put-secret-value --secret-id smfb-poc/google-oauth --secret-string file:///tmp/smfb-google-oauth.json` instead. The CDK stack references the secret by name (`{{resolve:secretsmanager:...}}`) and never embeds secret values.

## Build and deploy

From the repo root / `infra/`:

```bash
cd infra
npm install
npm run build
npm run build:web     # builds web/dist (the static app is copied into S3 by CDK)
```

The stack requires `web/dist/index.html`; if it is missing CDK synth fails with a clear message.

```bash
export CDK_DEFAULT_ACCOUNT=<AWS_ACCOUNT_ID>
export CDK_DEFAULT_REGION=us-east-2

npx cdk bootstrap aws://<AWS_ACCOUNT_ID>/us-east-2 --profile personal
```

Then deploy:

```bash
npx cdk deploy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2 \
  -c budgetEmail="you@example.com" \
  -c budgetAmountUsd=10
```

Optional contexts:
- `-c googleSecretName=smfb-poc/google-oauth` (default)
- `-c cognitoDomainPrefix=smfb-poc-<AWS_ACCOUNT_ID>` (default; must be globally unique in the region; update the Google redirect URI if changed)

`-c budgetEmail`/`-c budgetAmountUsd` are optional; without `budgetEmail` the budget has no email subscribers. First deploy builds `Dockerfile.lambda` locally with Docker, pushes to ECR, and creates CloudFront/Cognito resources (several minutes).

Stack outputs include:

- `AppUrl` — CloudFront HTTPS URL for the web app
- `CognitoDomain` — hosted UI domain (`https://smfb-poc-<account>.auth.us-east-2.amazoncognito.com`)
- `GoogleRedirectUri` — value that must be in the Google OAuth client
- `CognitoClientId`, `CognitoUserPoolId`
- `FunctionUrl`, `TableName`, `StagingBucketName`, `WebBucketName`, `GoogleOAuthSecretName`

## Test it

1. Open `AppUrl` in a browser.
2. Click **Continue with Google** and sign in with the Google account added as a test user.
3. You should land back on `/auth/callback` → dashboard, with matches/favorites/opponents isolated to your Google user.
4. Import a replay → browser asks Lambda for a presigned S3 URL (scoped to your user prefix) → uploads directly to S3 → Lambda decodes and writes to DynamoDB under your Cognito `sub` partition.
5. Refresh `/matches/<id>` directly to confirm SPA fallback.
6. Use **Sign out** in the sidebar to test Cognito logout.

API requests require an `Authorization: Bearer <Cognito access token>` header (the browser adds it automatically). `/api/config`, `/api/health` are public; everything else requires a valid Cognito token. The POC access key (`x-smfb-poc-key`) is no longer used by the deployed stack.

Local development (Docker Compose app + DynamoDB Local) is unchanged: `/api/config` returns `authMode: local`, `uploadMode: multipart`, and there is no login gate.

## Teardown

```bash
cd infra
npx cdk destroy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2
```

This deletes the POC table, staging/web buckets, CloudFront distribution, Cognito user pool/domain/client, SSM client-ID parameter, logs, budget and Lambda. The external Secrets Manager secret `smfb-poc/google-oauth` is **not** deleted by the stack; delete it separately if desired:

```bash
AWS_PROFILE=personal aws secretsmanager delete-secret \
  --region us-east-2 \
  --secret-id smfb-poc/google-oauth \
  --force-delete-without-recovery
```

`cdk destroy` still synthesizes the app, so keep `web/dist` in place (or rerun `npm run build:web`) and pass the same account/region context flags.
