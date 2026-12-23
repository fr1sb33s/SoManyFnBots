import {
  BatchWriteItemCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ScanCommand,
  type AttributeValue,
  type DynamoDBClientConfig,
  type WriteRequest,
} from '@aws-sdk/client-dynamodb';

export interface SeedCloudOptions {
  /** Local DynamoDB endpoint (e.g. http://127.0.0.1:8000 for DynamoDB Local). */
  sourceEndpoint: string;
  sourceTable: string;
  sourceRegion?: string;
  /** Local partition to copy (default: local). */
  sourceUser: string;
  targetTable: string;
  targetRegion: string;
  /** Optional target endpoint override (used by tests; real AWS uses the default endpoint). */
  targetEndpoint?: string;
  /** Cognito `sub` to receive the copied data. */
  targetUser: string;
  /** When false (default), only report what would be copied. */
  apply?: boolean;
  log?: (line: string) => void;
}

export interface SeedCloudResult {
  dryRun: boolean;
  counts: {
    matches: number;
    matchDetails: number;
    favorites: number;
  };
  skipped: {
    watch: number;
    meta: number;
    other: number;
  };
  /** Number of items written to the target table (0 on dry runs). */
  written: number;
  warnings: string[];
}

const BATCH_SIZE = 25;

type ItemKind = 'match' | 'matchDetail' | 'favorite' | 'watch' | 'meta' | 'other';

function classifySk(sk: string): ItemKind {
  if (sk.startsWith('MATCHDETAIL#')) return 'matchDetail';
  if (sk.startsWith('MATCH#')) return 'match';
  if (sk.startsWith('FAVORITE#')) return 'favorite';
  if (sk.startsWith('WATCH#')) return 'watch';
  if (sk.startsWith('META#')) return 'meta';
  return 'other';
}

function normalizeUser(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (trimmed.startsWith('USER#')) {
    throw new Error(`${label} must be the raw user ID (e.g. the Cognito sub), not "${trimmed}".`);
  }
  return trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function localClientConfig(endpoint: string, region: string): DynamoDBClientConfig {
  return {
    endpoint,
    region,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID?.trim() || 'local',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY?.trim() || 'local',
    },
  };
}

function errorName(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? (error as { name?: string }).name : undefined;
}

/**
 * One-time migration helper: copies a user's local DynamoDB library
 * (`USER#<sourceUser>` partition) into another DynamoDB table under
 * `USER#<targetUser>`, preserving every attribute except `pk`/`userId`.
 *
 * Only match summaries, match details and favorites are copied. Watcher state
 * (`WATCH#`) and migration markers (`META#`) are local-only concerns and are
 * skipped. Writes are idempotent PutItem upserts via BatchWriteItem; existing
 * target items are never deleted.
 */
export async function seedLocalDynamoToCloud(options: SeedCloudOptions): Promise<SeedCloudResult> {
  const sourceEndpoint = options.sourceEndpoint.trim();
  const sourceTable = options.sourceTable.trim();
  const targetTable = options.targetTable.trim();
  const targetRegion = options.targetRegion.trim();
  const sourceRegion = options.sourceRegion?.trim() || 'us-east-1';
  if (!sourceEndpoint) throw new Error('A source endpoint is required.');
  if (!sourceTable) throw new Error('A source table name is required.');
  if (!targetTable) throw new Error('A target table name is required.');
  if (!targetRegion) throw new Error('A target region is required.');

  const sourceUser = normalizeUser(options.sourceUser, 'sourceUser');
  const targetUser = normalizeUser(options.targetUser, 'targetUser');
  const apply = options.apply === true;
  const log = options.log ?? (() => {});

  const source = new DynamoDBClient(localClientConfig(sourceEndpoint, sourceRegion));
  const target = new DynamoDBClient(
    options.targetEndpoint?.trim()
      ? localClientConfig(options.targetEndpoint.trim(), targetRegion)
      : { region: targetRegion },
  );

  const result: SeedCloudResult = {
    dryRun: !apply,
    counts: { matches: 0, matchDetails: 0, favorites: 0 },
    skipped: { watch: 0, meta: 0, other: 0 },
    written: 0,
    warnings: [],
  };

  try {
    try {
      await target.send(new DescribeTableCommand({ TableName: targetTable }));
    } catch (error) {
      if (errorName(error) === 'ResourceNotFoundException') {
        throw new Error(
          `Target table "${targetTable}" was not found in ${targetRegion}. Check the table name, region, and AWS profile.`,
        );
      }
      throw error;
    }

    const sourcePk = `USER#${sourceUser}`;
    const items: Array<Record<string, AttributeValue>> = [];
    const summaryIds = new Set<string>();
    const detailIds = new Set<string>();
    let exclusiveStartKey: Record<string, AttributeValue> | undefined;

    try {
      do {
        const output = await source.send(
          new ScanCommand({
            TableName: sourceTable,
            FilterExpression: '#pk = :pk',
            ExpressionAttributeNames: { '#pk': 'pk' },
            ExpressionAttributeValues: { ':pk': { S: sourcePk } },
            ConsistentRead: true,
            ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
          }),
        );

        for (const item of output.Items ?? []) {
          const sk = item.sk?.S ?? '';
          const kind = classifySk(sk);
          if (kind === 'match') {
            result.counts.matches += 1;
            summaryIds.add(sk.slice('MATCH#'.length));
          } else if (kind === 'matchDetail') {
            result.counts.matchDetails += 1;
            detailIds.add(sk.slice('MATCHDETAIL#'.length));
          } else if (kind === 'favorite') {
            result.counts.favorites += 1;
          } else if (kind === 'watch') {
            result.skipped.watch += 1;
            continue;
          } else if (kind === 'meta') {
            result.skipped.meta += 1;
            continue;
          } else {
            result.skipped.other += 1;
            continue;
          }

          const copy: Record<string, AttributeValue> = { ...item };
          copy.pk = { S: `USER#${targetUser}` };
          copy.userId = { S: targetUser };
          items.push(copy);
        }

        exclusiveStartKey = output.LastEvaluatedKey as Record<string, AttributeValue> | undefined;
      } while (exclusiveStartKey);
    } catch (error) {
      if (errorName(error) === 'ResourceNotFoundException') {
        throw new Error(
          `Source table "${sourceTable}" was not found at ${sourceEndpoint}. Is local DynamoDB running (docker compose up -d dynamodb)?`,
        );
      }
      throw error;
    }

    for (const id of summaryIds) {
      if (!detailIds.has(id)) {
        result.warnings.push(`MATCH#${id} has no matching MATCHDETAIL#${id} item.`);
      }
    }
    for (const id of detailIds) {
      if (!summaryIds.has(id)) {
        result.warnings.push(`MATCHDETAIL#${id} has no matching MATCH#${id} item.`);
      }
    }

    const total = items.length;
    log(
      `Found ${total} copyable item(s) under ${sourcePk}: ${result.counts.matches} match summaries, ${result.counts.matchDetails} match details, ${result.counts.favorites} favorites.`,
    );
    if (result.skipped.watch || result.skipped.meta || result.skipped.other) {
      log(
        `Skipped ${result.skipped.watch} watcher state item(s), ${result.skipped.meta} migration marker(s), and ${result.skipped.other} unknown item(s).`,
      );
    }
    for (const warning of result.warnings) log(`Warning: ${warning}`);

    if (!apply) return result;

    for (let offset = 0; offset < items.length; offset += BATCH_SIZE) {
      const batch = items.slice(offset, offset + BATCH_SIZE);
      let requests: WriteRequest[] = batch.map((item) => ({ PutRequest: { Item: item } }));

      for (let attempt = 0; requests.length > 0; attempt += 1) {
        const output = await target.send(
          new BatchWriteItemCommand({
            RequestItems: { [targetTable]: requests },
          }),
        );
        const unprocessed = (output.UnprocessedItems?.[targetTable] ?? []) as WriteRequest[];
        if (unprocessed.length === 0) break;
        if (attempt >= 8) {
          throw new Error(
            `Target DynamoDB left ${unprocessed.length} item(s) unprocessed after retries; re-run with --apply to finish.`,
          );
        }
        await sleep(50 * 2 ** attempt);
        requests = unprocessed;
      }
      result.written += batch.length;
    }

    return result;
  } finally {
    source.destroy();
    target.destroy();
  }
}
