#!/usr/bin/env bash
# Build and deploy the So Many Fn Bots POC platform to AWS.
#
# Usage:
#   ./scripts/deploy-cloud.sh [options]
#   npm run deploy:cloud -- [options]
#
# The script:
#   1. Resolves/validates the AWS profile, account, region, Google OAuth secret
#      (and current secret version), and existing budget settings.
#   2. Checks Node.js, npm, .NET, AWS CLI, and Docker prerequisites.
#   3. Builds the .NET decoder, Node server, React web app, and CDK app.
#   4. Runs `cdk deploy` for SmfbPocStack with the required context flags.
#
# It never reads or writes secret values and never stores the AWS account ID
# in the repository. Local/self-hosted mode is untouched.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STACK_NAME="SmfbPocStack"

die() {
  echo "Error: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage:
  ./scripts/deploy-cloud.sh [options]
  npm run deploy:cloud -- [options]

Options:
  --profile <name>               AWS CLI profile (default: $SMFB_AWS_PROFILE, $AWS_PROFILE, or "personal")
  --region <region>              AWS region (default: $SMFB_AWS_REGION or us-east-2)
  --account <12-digit-id>        Expected AWS account ID; verified against the profile with STS
                                 (default: profile account from STS, or $SMFB_AWS_ACCOUNT_ID / $AWS_ACCOUNT_ID)
  --google-secret-name <name>    Secrets Manager secret name (default: $SMFB_GOOGLE_SECRET_NAME or google-oauth-client)
  --google-secret-version <id>   Secret version ID to pin (default: current AWSCURRENT version from Secrets Manager)
  --budget-email <email>         Budget alert email (default: existing deployed budget email, or no email)
  --budget-amount <usd>          Monthly budget limit (default: existing deployed budget limit, or 10)
  --no-budget-email              Deploy without budget email subscribers (suppresses auto-discovery)
  --skip-build                   Skip `npm run build` / CDK TypeScript build (use existing artifacts)
  -y, --yes                      Non-interactive deploy (passes --require-approval never to CDK)
  -h, --help                     Show this help

Environment:
  SMFB_DOTNET=/path/to/dotnet    Path to .NET 10 SDK binary if it is not on PATH
  DOTNET_ROOT=/path/to/dotnet    .NET SDK root containing the `dotnet` binary
  SMFB_AWS_PROFILE, SMFB_AWS_REGION, SMFB_AWS_ACCOUNT_ID,
  SMFB_GOOGLE_SECRET_NAME, SMFB_GOOGLE_SECRET_VERSION,
  SMFB_BUDGET_EMAIL, SMFB_BUDGET_AMOUNT

Examples:
  ./scripts/deploy-cloud.sh --profile personal
  npm run deploy:cloud -- --profile personal --yes
  SMFB_DOTNET=/tmp/opencode/dotnet/dotnet ./scripts/deploy-cloud.sh --profile personal
EOF
}

require_arg() {
  [[ $# -ge 2 && -n "${2:-}" ]] || die "$1 requires a value"
}

PROFILE="${SMFB_AWS_PROFILE:-${AWS_PROFILE:-personal}}"
REGION="${SMFB_AWS_REGION:-us-east-2}"
ACCOUNT_ID="${SMFB_AWS_ACCOUNT_ID:-${AWS_ACCOUNT_ID:-${CDK_DEFAULT_ACCOUNT:-}}}"
GOOGLE_SECRET_NAME="${SMFB_GOOGLE_SECRET_NAME:-google-oauth-client}"
GOOGLE_SECRET_VERSION="${SMFB_GOOGLE_SECRET_VERSION:-}"
BUDGET_EMAIL="${SMFB_BUDGET_EMAIL:-}"
BUDGET_AMOUNT="${SMFB_BUDGET_AMOUNT:-}"
NO_BUDGET_EMAIL=0
SKIP_BUILD=0
AUTO_APPROVE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      require_arg "$@"; PROFILE="$2"; shift 2 ;;
    --profile=*)
      PROFILE="${1#*=}"; shift ;;
    --region)
      require_arg "$@"; REGION="$2"; shift 2 ;;
    --region=*)
      REGION="${1#*=}"; shift ;;
    --account)
      require_arg "$@"; ACCOUNT_ID="$2"; shift 2 ;;
    --account=*)
      ACCOUNT_ID="${1#*=}"; shift ;;
    --google-secret-name)
      require_arg "$@"; GOOGLE_SECRET_NAME="$2"; shift 2 ;;
    --google-secret-name=*)
      GOOGLE_SECRET_NAME="${1#*=}"; shift ;;
    --google-secret-version)
      require_arg "$@"; GOOGLE_SECRET_VERSION="$2"; shift 2 ;;
    --google-secret-version=*)
      GOOGLE_SECRET_VERSION="${1#*=}"; shift ;;
    --budget-email)
      require_arg "$@"; BUDGET_EMAIL="$2"; shift 2 ;;
    --budget-email=*)
      BUDGET_EMAIL="${1#*=}"; shift ;;
    --budget-amount)
      require_arg "$@"; BUDGET_AMOUNT="$2"; shift 2 ;;
    --budget-amount=*)
      BUDGET_AMOUNT="${1#*=}"; shift ;;
    --no-budget-email)
      NO_BUDGET_EMAIL=1; shift ;;
    --skip-build)
      SKIP_BUILD=1; shift ;;
    -y|--yes)
      AUTO_APPROVE=1; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      die "Unknown argument: $1 (run with --help for usage)" ;;
  esac
done

[[ -n "$PROFILE" ]] || die "AWS profile cannot be empty."
[[ -n "$REGION" ]] || die "AWS region cannot be empty."
[[ -n "$GOOGLE_SECRET_NAME" ]] || die "Google secret name cannot be empty."

# ---------------------------------------------------------------------------
# Preflight: local toolchain
# ---------------------------------------------------------------------------
for cmd in node npm npx aws docker; do
  command -v "$cmd" >/dev/null 2>&1 || die "Required command not found: $cmd"
done

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12)) {
    console.error(`Node.js >= 22.12 is required (found ${process.versions.node}).`);
    process.exit(1);
  }
' || die "Please install Node.js 22.12 or newer."

if [[ -n "${SMFB_DOTNET:-}" ]]; then
  [[ -x "$SMFB_DOTNET" ]] || die "SMFB_DOTNET is not executable: $SMFB_DOTNET"
  export PATH="$(dirname "$SMFB_DOTNET"):$PATH"
elif [[ -n "${DOTNET_ROOT:-}" && -x "${DOTNET_ROOT}/dotnet" ]]; then
  export PATH="${DOTNET_ROOT}:$PATH"
fi
command -v dotnet >/dev/null 2>&1 || die "dotnet not found. Install the .NET 10 SDK or set SMFB_DOTNET=/path/to/dotnet."
DOTNET_VERSION="$(dotnet --version 2>/dev/null || true)"
[[ -n "$DOTNET_VERSION" ]] || die "dotnet is present but not runnable. Check SMFB_DOTNET/DOTNET_ROOT."
if ! dotnet --list-sdks 2>/dev/null | grep -q '^10\.'; then
  echo "Warning: .NET 10 SDK was not found via 'dotnet --list-sdks' (found version: $DOTNET_VERSION). The parser build may fail." >&2
fi

if ! docker info >/dev/null 2>&1; then
  die "Docker daemon is not accessible. Start Docker (Docker Desktop/engine) and ensure this user can access the Docker socket; CDK builds the Lambda container image with Docker."
fi

# ---------------------------------------------------------------------------
# Resolve and verify the AWS target before doing any builds
# ---------------------------------------------------------------------------
STS_ACCOUNT="$(aws sts get-caller-identity --profile "$PROFILE" --query Account --output text 2>/dev/null)" \
  || die "Could not authenticate with AWS profile '$PROFILE'. Check the profile/SSO session and try again."
if [[ -z "$ACCOUNT_ID" ]]; then
  ACCOUNT_ID="$STS_ACCOUNT"
elif [[ "$ACCOUNT_ID" != "$STS_ACCOUNT" ]]; then
  die "Requested account '$ACCOUNT_ID' does not match STS account '$STS_ACCOUNT' for profile '$PROFILE'. Refusing to deploy to the wrong account."
fi
[[ "$ACCOUNT_ID" =~ ^[0-9]{12}$ ]] || die "AWS account ID must be 12 digits (got '$ACCOUNT_ID')."

if [[ -z "$GOOGLE_SECRET_VERSION" ]]; then
  GOOGLE_SECRET_VERSION="$(
    aws secretsmanager describe-secret \
      --profile "$PROFILE" \
      --region "$REGION" \
      --secret-id "$GOOGLE_SECRET_NAME" \
      --query 'VersionIdsToStages' \
      --output json \
      | node -e '
        let input = "";
        process.stdin.on("data", (chunk) => (input += chunk));
        process.stdin.on("end", () => {
          const stages = JSON.parse(input);
          const current = Object.keys(stages).find(
            (versionId) => Array.isArray(stages[versionId]) && stages[versionId].includes("AWSCURRENT")
          );
          if (!current) {
            console.error("No AWSCURRENT version found for secret.");
            process.exit(1);
          }
          console.log(current);
        });
      '
  )" || die "Could not resolve the AWSCURRENT version of secret '$GOOGLE_SECRET_NAME' in $REGION with profile '$PROFILE'. Create the secret first (see infra/README.md) or pass --google-secret-version."
fi

# Preserve existing budget settings when redeploying unless explicitly overridden.
if [[ "$NO_BUDGET_EMAIL" -eq 1 ]]; then
  BUDGET_EMAIL=""
fi

EXISTING_TEMPLATE=""
if aws cloudformation describe-stacks \
  --profile "$PROFILE" \
  --region "$REGION" \
  --stack-name "$STACK_NAME" >/dev/null 2>&1; then
  EXISTING_TEMPLATE="$(aws cloudformation get-template \
    --profile "$PROFILE" \
    --region "$REGION" \
    --stack-name "$STACK_NAME" \
    --output json)" \
    || die "Could not read the existing $STACK_NAME template to preserve budget settings. Pass --budget-email/--budget-amount (or --no-budget-email) explicitly, or fix CloudFormation read permissions."
fi

if [[ -n "$EXISTING_TEMPLATE" ]]; then
  DISCOVERED_BUDGET="$(printf '%s' "$EXISTING_TEMPLATE" | node -e '
    let input = "";
    process.stdin.on("data", (chunk) => (input += chunk));
    process.stdin.on("end", () => {
      try {
        const response = JSON.parse(input);
        let template = response.TemplateBody;
        if (typeof template === "string") template = JSON.parse(template);
        let email = "";
        let amount = "";
        for (const resource of Object.values(template.Resources ?? {})) {
          if (resource?.Type !== "AWS::Budgets::Budget") continue;
          const budget = resource.Properties?.Budget;
          if (!amount && budget?.BudgetLimit?.Amount !== undefined) amount = String(budget.BudgetLimit.Amount);
          if (!email) {
            const notifications = resource.Properties?.NotificationsWithSubscribers ?? [];
            for (const notification of notifications) {
              const subscriber = notification?.Subscribers?.find((entry) => entry?.SubscriptionType === "EMAIL");
              if (subscriber?.Address) { email = subscriber.Address; break; }
            }
          }
        }
        console.log(`${email}|${amount}`);
      } catch {
        console.log("|");
      }
    });
  ')"
  IFS='|' read -r DISCOVERED_EMAIL DISCOVERED_AMOUNT <<< "$DISCOVERED_BUDGET"
  if [[ "$NO_BUDGET_EMAIL" -eq 0 && -z "$BUDGET_EMAIL" && -n "${DISCOVERED_EMAIL:-}" ]]; then
    BUDGET_EMAIL="$DISCOVERED_EMAIL"
  fi
  if [[ -z "$BUDGET_AMOUNT" && -n "${DISCOVERED_AMOUNT:-}" ]]; then
    BUDGET_AMOUNT="$DISCOVERED_AMOUNT"
  fi
fi

BUDGET_AMOUNT="${BUDGET_AMOUNT:-10}"
node -e '
  const value = Number(process.argv[1]);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`Invalid budget amount: ${process.argv[1]}`);
    process.exit(1);
  }
' "$BUDGET_AMOUNT" || die "Budget amount must be a positive number."

COMMIT="${SMFB_DEPLOY_COMMIT:-$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)}"
if [[ -n "$(git -C "$ROOT_DIR" status --porcelain 2>/dev/null || true)" ]]; then
  COMMIT="${COMMIT}+dirty"
fi

echo "Deploy target:"
echo "  Stack:       $STACK_NAME"
echo "  Account:     $ACCOUNT_ID"
echo "  Region:      $REGION"
echo "  Profile:     $PROFILE"
echo "  Commit:      $COMMIT"
echo "  Google secret: $GOOGLE_SECRET_NAME (version $GOOGLE_SECRET_VERSION)"
echo "  Budget:      \$$BUDGET_AMOUNT/month, email: ${BUDGET_EMAIL:-(none)}"

# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------
if [[ ! -d "$ROOT_DIR/infra/node_modules" ]]; then
  echo "==> Installing infra dependencies"
  (cd "$ROOT_DIR/infra" && npm ci)
fi

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
    echo "==> Installing app dependencies"
    (cd "$ROOT_DIR" && npm ci)
  fi
  echo "==> Building parser, server, and web app"
  (cd "$ROOT_DIR" && npm run build)
  echo "==> Building CDK app"
  (cd "$ROOT_DIR/infra" && npm run build)
else
  echo "==> Skipping builds (--skip-build)"
fi

[[ -f "$ROOT_DIR/web/dist/index.html" ]] || die "web/dist/index.html is missing. Run without --skip-build (or run npm run build -w web)."

# ---------------------------------------------------------------------------
# Deploy
# ---------------------------------------------------------------------------
export CDK_DEFAULT_ACCOUNT="$ACCOUNT_ID"
export CDK_DEFAULT_REGION="$REGION"

CDK_ARGS=(
  deploy
  --profile "$PROFILE"
  --no-notices
  -c "account=$ACCOUNT_ID"
  -c "region=$REGION"
  -c "googleSecretName=$GOOGLE_SECRET_NAME"
  -c "googleSecretVersion=$GOOGLE_SECRET_VERSION"
  -c "budgetAmountUsd=$BUDGET_AMOUNT"
)
if [[ -n "$BUDGET_EMAIL" ]]; then
  CDK_ARGS+=(-c "budgetEmail=$BUDGET_EMAIL")
fi
if [[ "$AUTO_APPROVE" -eq 1 ]]; then
  CDK_ARGS+=(--require-approval never)
fi

echo "==> Deploying $STACK_NAME to $ACCOUNT_ID/$REGION"
(
  cd "$ROOT_DIR/infra"
  npx cdk "${CDK_ARGS[@]}"
)

APP_URL="$(aws cloudformation describe-stacks \
  --profile "$PROFILE" \
  --region "$REGION" \
  --stack-name "$STACK_NAME" \
  --query 'Stacks[0].Outputs[?OutputKey==`AppUrl`]|[0].OutputValue' \
  --output text 2>/dev/null || true)"

echo
echo "Deployment complete."
if [[ -n "$APP_URL" && "$APP_URL" != "None" ]]; then
  echo "App URL: $APP_URL"
fi
