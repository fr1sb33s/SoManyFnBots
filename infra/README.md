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

The Cognito Google identity provider reads two top-level keys from AWS Secrets Manager secret **`google-oauth-client`** in `us-east-2`:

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
  --name google-oauth-client \
  --description "Google OAuth client for So Many Fn Bots POC" \
  --secret-string file:///tmp/smfb-google-oauth.json
rm -f /tmp/smfb-google-oauth.json
```

If the secret already exists, update it with `put-secret-value --secret-id google-oauth-client --secret-string file:///tmp/smfb-google-oauth.json` instead. The CDK stack references the secret by name (`{{resolve:secretsmanager:...}}`) and never embeds secret values.

**Updating the secret later:** CloudFormation only re-resolves a dynamic reference when the resource's template properties change. After updating the Google client values, get the new secret version ID and pass it as `-c googleSecretVersion=<version-id>` on the next deploy to force Cognito's identity provider to update:

```bash
export GOOGLE_SECRET_VERSION=$(AWS_PROFILE=personal aws secretsmanager describe-secret \
  --region us-east-2 \
  --secret-id google-oauth-client \
  --query 'VersionIdsToStages' --output json \
  | python3 -c 'import json,sys; print(next(k for k,v in json.load(sys.stdin).items() if "AWSCURRENT" in v))')
```

Then include `-c googleSecretVersion="$GOOGLE_SECRET_VERSION"` in `cdk deploy`. Verify the resulting `ProviderDetails.client_id` in Cognito matches the Google OAuth client ID (see Troubleshooting below).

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

Then deploy (recommended one-command wrapper):

```bash
# From the repo root:
npm run deploy:cloud -- --profile personal

# Or directly:
./scripts/deploy-cloud.sh --profile personal
```

The deploy script checks Node 22.12+, .NET 10, Docker, and AWS credentials; resolves the account from STS (refusing a mismatched `--account`); automatically pins the current `AWSCURRENT` Secrets Manager version for the Google OAuth secret; preserves the existing deployed budget email/limit unless overridden; rebuilds the parser, server, web app, and CDK app; and runs `cdk deploy`. Pass `--yes` for non-interactive CDK approval, `--budget-email you@example.com`/`--budget-amount 10` to set budget values explicitly, or `--skip-build` to reuse existing artifacts. Run `./scripts/deploy-cloud.sh --help` for all options. If `dotnet` is not on `PATH`, set `SMFB_DOTNET=/path/to/dotnet` or `DOTNET_ROOT=/path/to/dotnet`.

Manual CDK deploy alternative:

```bash
npx cdk deploy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2 \
  -c googleSecretName=google-oauth-client \
  -c googleSecretVersion="<secret-version-id>" \
  -c budgetEmail="you@example.com" \
  -c budgetAmountUsd=10
```

Optional contexts:
- `-c googleSecretName=google-oauth-client` (default)
- `-c googleSecretVersion=<version-id>` (optional; needed to force a refresh after updating the secret; the wrapper resolves this automatically)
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

## Desktop auto-upload agent

Cloud users can install a small desktop watcher (`smfb-agent`) that monitors their Fortnite Demos folder and auto-uploads new replays via the same presigned S3 flow. The stack now registers the agent's loopback OAuth callback `http://localhost:53682/callback` on the Cognito app client, so redeploy the stack before using `login`.

See [`../docs/desktop-agent.md`](../docs/desktop-agent.md) for building the standalone executable, Google login, watching the Demos folder, and cron/Task Scheduler examples.

## Seed local DynamoDB library into your cloud account

Once Google sign-in works, you can copy your existing local DynamoDB library into your cloud user partition (`USER#<cognito-sub>`). The script is idempotent: it upserts match summaries, match details and favorites, rewrites `pk`/`userId` to your Cognito `sub`, and leaves existing cloud items untouched. It skips `WATCH#` watcher state and `META#` migration markers.

1. Make sure local DynamoDB is running and has your library (`docker compose up -d dynamodb` from the repo root).

2. Find your Cognito `sub` (use your Google email to pick the right row):

```bash
POOL_ID=$(AWS_PROFILE=personal aws cloudformation describe-stacks \
  --region us-east-2 --stack-name SmfbPocStack \
  --query 'Stacks[0].Outputs[?OutputKey==`CognitoUserPoolId`]|[0].OutputValue' --output text)

AWS_PROFILE=personal aws cognito-idp list-users \
  --region us-east-2 --user-pool-id "$POOL_ID" \
  --query 'Users[].{sub:Attributes[?Name==`sub`].Value|[0],email:Attributes[?Name==`email`].Value|[0]}' \
  --output table
```

3. From the repo root, dry-run first (no writes), then apply:

```bash
npm run seed:cloud -- --profile personal --target-user "<cognito-sub>"
npm run seed:cloud -- --profile personal --target-user "<cognito-sub>" --apply
```

Defaults: source `http://127.0.0.1:8000` / table `so-many-fn-bots` / user `local`; target table `so-many-fn-bots-poc` in `us-east-2`. Override with `--source-endpoint`, `--source-table`, `--source-user`, `--target-table`, or `--target-region` if needed. The script uses the AWS SDK default credential/profile chain and never stores credentials.

## Troubleshooting

### Google shows "The OAuth client was not found" / `Error 401: invalid_client`

Cognito sends its stored Google `client_id` to Google; Google does not recognize it. Check (without printing the client secret):

```bash
AWS_PROFILE=personal python3 - <<'PY'
import json, os, subprocess

env = {**os.environ, "AWS_PROFILE": "personal"}
def aws(*args):
    return json.loads(subprocess.check_output(["aws", *args, "--region", "us-east-2", "--output", "json"], env=env))

stack = aws("cloudformation", "describe-stacks", "--stack-name", "SmfbPocStack")["Stacks"][0]
outputs = {o["OutputKey"]: o["OutputValue"] for o in stack.get("Outputs", [])}
pool_id = outputs["CognitoUserPoolId"]
secret_name = outputs.get("GoogleOAuthSecretName", "google-oauth-client")
idp = aws("cognito-idp", "describe-identity-provider", "--user-pool-id", pool_id, "--provider-name", "Google")["IdentityProvider"]["ProviderDetails"]
data = json.loads(aws("secretsmanager", "get-secret-value", "--secret-id", secret_name)["SecretString"])
cid = data.get("client_id") if isinstance(data.get("client_id"), str) else ""
cog = idp.get("client_id", "")
print("stack status:", stack["StackStatus"])
print("secret name:", secret_name, "keys:", sorted(data.keys()))
print("secret client_id ends .apps.googleusercontent.com:", cid.endswith(".apps.googleusercontent.com"))
print("secret client_id has whitespace/quotes:", any(c.isspace() or c in '"\'' for c in cid))
print("cognito client_id == secret client_id:", cog == cid)
print("cognito client_id ends .apps.googleusercontent.com:", cog.endswith(".apps.googleusercontent.com"))
print("cognito authorize_scopes:", idp.get("authorize_scopes"))
for e in aws("cloudformation", "describe-stack-events", "--stack-name", "SmfbPocStack")["StackEvents"]:
    if "GoogleProvider" in e.get("LogicalResourceId", "") and e.get("ResourceStatus") in (
        "CREATE_COMPLETE", "UPDATE_COMPLETE", "CREATE_FAILED", "UPDATE_FAILED"
    ):
        print("latest GoogleProvider event:", e["Timestamp"], e["ResourceStatus"])
        break
PY
```

- If `cognito client_id == secret client_id` is `False` (or the stack events show no recent `GoogleProvider` update), the stack still has a stale client ID. Update the secret if needed, then redeploy with `npm run build` and `-c googleSecretVersion=<AWSCURRENT version id>`.
- If they match but Google still returns `invalid_client`, the `client_id` in the secret is not a live Google **Web application** OAuth client ID. In Google Cloud Console → APIs & Services → Credentials, confirm the OAuth 2.0 Client ID (format `<project-number>-<random>.apps.googleusercontent.com`) still exists and matches the secret's `client_id`; recreate the Web client and update the secret if it was deleted. Also confirm `client_secret` is the matching secret for that same client. Then redeploy with the new secret version ID.

## Teardown

```bash
cd infra
npx cdk destroy --profile personal \
  -c account=<AWS_ACCOUNT_ID> \
  -c region=us-east-2
```

This deletes the POC table, staging/web buckets, CloudFront distribution, Cognito user pool/domain/client, SSM client-ID parameter, logs, budget and Lambda. The external Secrets Manager secret `google-oauth-client` is **not** deleted by the stack; delete it separately if desired:

```bash
AWS_PROFILE=personal aws secretsmanager delete-secret \
  --region us-east-2 \
  --secret-id google-oauth-client \
  --force-delete-without-recovery
```

`cdk destroy` still synthesizes the app, so keep `web/dist` in place (or rerun `npm run build:web`) and pass the same account/region context flags.
