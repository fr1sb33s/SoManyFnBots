#!/usr/bin/env node
/**
 * One-time migration script: copy the local DynamoDB library (default user
 * `local`) into the deployed AWS POC table under your Cognito `sub`.
 *
 * Dry run by default; pass --apply to write. Run via:
 *   npm run seed:cloud -- --profile personal --target-user <cognito-sub>
 *   npm run seed:cloud -- --profile personal --target-user <cognito-sub> --apply
 */
import { seedLocalDynamoToCloud } from '../server/dist/seed-cloud.js';

function usage() {
  console.log(`Usage:
  npm run seed:cloud -- --profile <aws-profile> --target-user <cognito-sub> [options]

Required:
  --target-user <id>     Cognito sub of the cloud user who should receive the data
                         (run with --apply to actually write; dry run otherwise)

Options:
  --profile <name>            AWS CLI profile for the target table (sets AWS_PROFILE)
  --source-endpoint <url>     Local DynamoDB endpoint (default: http://127.0.0.1:8000)
  --source-table <name>       Local DynamoDB table (default: so-many-fn-bots)
  --source-region <region>    Local DynamoDB region (default: us-east-1)
  --source-user <id>          Local user partition to copy (default: local)
  --target-table <name>       Cloud table (default: so-many-fn-bots-poc)
  --target-region <region>    Cloud region (default: us-east-2)
  --apply                     Write the items (without this flag, only reports counts)
  -h, --help                  Show this help

Get your Cognito sub:
  POOL_ID=$(AWS_PROFILE=personal aws cloudformation describe-stacks \\
    --region us-east-2 --stack-name SmfbPocStack \\
    --query 'Stacks[0].Outputs[?OutputKey==\`CognitoUserPoolId\`]|[0].OutputValue' --output text)
  AWS_PROFILE=personal aws cognito-idp list-users --region us-east-2 \\
    --user-pool-id "$POOL_ID" \\
    --query 'Users[].{sub:Attributes[?Name==\`sub\`].Value|[0],email:Attributes[?Name==\`email\`].Value|[0]}' \\
    --output table`);
}

function parseArgs(argv) {
  const opts = {
    sourceEndpoint: 'http://127.0.0.1:8000',
    sourceTable: 'so-many-fn-bots',
    sourceRegion: 'us-east-1',
    sourceUser: 'local',
    targetTable: 'so-many-fn-bots-poc',
    targetRegion: 'us-east-2',
    targetUser: '',
    profile: '',
    apply: false,
  };

  const valueFlags = new Map([
    ['--source-endpoint', 'sourceEndpoint'],
    ['--source-table', 'sourceTable'],
    ['--source-region', 'sourceRegion'],
    ['--source-user', 'sourceUser'],
    ['--target-table', 'targetTable'],
    ['--target-region', 'targetRegion'],
    ['--target-user', 'targetUser'],
    ['--profile', 'profile'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--apply') {
      opts.apply = true;
      continue;
    }
    if (valueFlags.has(arg)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value.`);
      opts[valueFlags.get(arg)] = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    usage();
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    usage();
    return;
  }
  if (!opts.targetUser.trim()) {
    console.error('--target-user is required (your Cognito sub).');
    usage();
    process.exitCode = 1;
    return;
  }
  if (opts.profile.trim()) process.env.AWS_PROFILE = opts.profile.trim();

  const profile = process.env.AWS_PROFILE?.trim() || '(default profile)';
  console.log(`Source: ${opts.sourceEndpoint} table=${opts.sourceTable} partition=USER#${opts.sourceUser}`);
  console.log(
    `Target: AWS ${opts.targetRegion} table=${opts.targetTable} partition=USER#${opts.targetUser} profile=${profile}`,
  );

  const result = await seedLocalDynamoToCloud({
    sourceEndpoint: opts.sourceEndpoint,
    sourceTable: opts.sourceTable,
    sourceRegion: opts.sourceRegion,
    sourceUser: opts.sourceUser,
    targetTable: opts.targetTable,
    targetRegion: opts.targetRegion,
    targetUser: opts.targetUser,
    apply: opts.apply,
    log: (line) => console.log(line),
  });

  if (result.dryRun) {
    console.log(
      `Dry run: no items written. Re-run with --apply to copy ${result.counts.matches + result.counts.matchDetails + result.counts.favorites} item(s).`,
    );
  } else {
    console.log(
      `Wrote ${result.written} item(s) to ${opts.targetTable} under USER#${opts.targetUser}. Existing cloud items were not deleted.`,
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
