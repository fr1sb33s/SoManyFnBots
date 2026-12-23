import { randomUUID } from 'node:crypto';
import dynalite from 'dynalite';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { MatchStore, type MatchStoreOptions } from '../src/store.js';

/**
 * In-process DynamoDB-compatible HTTP server for automated tests. Production
 * and local development use DynamoDB Local (see compose.yaml) or real AWS;
 * dynalite lets the test suite exercise the SDK and expressions without Docker.
 */
export class TestDynamo {
  endpoint = '';
  private server: any = null;

  async start(): Promise<void> {
    const server = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Could not determine dynalite test server port.');
    }
    this.endpoint = `http://127.0.0.1:${address.port}`;
    this.server = server;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  newTableName(): string {
    return `smfb-test-${randomUUID()}`;
  }

  storeOptions(overrides: Partial<MatchStoreOptions> = {}): MatchStoreOptions {
    return {
      tableName: this.newTableName(),
      endpoint: this.endpoint,
      region: 'us-east-1',
      userId: 'local',
      ...overrides,
    };
  }

  async createStore(overrides: Partial<MatchStoreOptions> = {}): Promise<MatchStore> {
    const store = new MatchStore(this.storeOptions(overrides));
    await store.init();
    return store;
  }
}

export async function updateMatchItem(
  options: { tableName: string; endpoint: string; userId?: string },
  matchId: string,
  updateExpression: string,
  values: Record<string, unknown>,
): Promise<void> {
  const client = new DynamoDBClient({
    endpoint: options.endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  const doc = DynamoDBDocumentClient.from(client);
  try {
    await doc.send(
      new UpdateCommand({
        TableName: options.tableName,
        Key: { pk: `USER#${options.userId ?? 'local'}`, sk: `MATCH#${matchId}` },
        UpdateExpression: updateExpression,
        ExpressionAttributeValues: values,
      }),
    );
  } finally {
    client.destroy();
  }
}
