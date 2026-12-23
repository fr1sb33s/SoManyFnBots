import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  IgnoreMode,
  RemovalPolicy,
  Size,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';

function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(dir, 'versions.txt')) && existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('Could not locate the repository root (versions.txt) from the CDK app.');
}

const repoRoot = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

export interface SmfbPocStackProps extends StackProps {
  /** Temporary shared secret for POC endpoints (required). */
  pocApiKey?: string;
  /** Optional AWS Budget email recipient. */
  budgetEmail?: string;
  /** Monthly POC budget amount in USD. */
  budgetAmountUsd: number;
}

export class SmfbPocStack extends Stack {
  constructor(scope: Construct, id: string, props: SmfbPocStackProps) {
    super(scope, id, props);

    const pocApiKey = props.pocApiKey?.trim();
    if (!pocApiKey || pocApiKey.length < 16) {
      throw new Error(
        'Pass a POC API key of at least 16 characters: npx cdk deploy --profile personal -c pocApiKey="$(openssl rand -hex 24)"',
      );
    }

    const uploadVersion = Number(readFileSync(path.join(repoRoot, 'versions.txt'), 'utf8').trim());
    if (!Number.isSafeInteger(uploadVersion) || uploadVersion < 1) {
      throw new Error('versions.txt must contain a positive integer.');
    }

    const webDist = path.join(repoRoot, 'web', 'dist');
    const webAssetsDir = path.join(webDist, 'assets');
    const webBundle = existsSync(webAssetsDir)
      ? readdirSync(webAssetsDir)
          .filter((name) => name.endsWith('.js'))
          .map((name) => readFileSync(path.join(webAssetsDir, name), 'utf8'))
          .join('\n')
      : '';
    if (!existsSync(path.join(webDist, 'index.html')) || !webBundle.includes('/api/uploads')) {
      throw new Error(
        'web/dist is missing or is not a cloud build. Build the cloud frontend first: VITE_CLOUD_MODE=poc npm run build -w web (or npm run build:web from infra).',
      );
    }

    const table = new dynamodb.Table(this, 'MatchesTable', {
      tableName: 'so-many-fn-bots-poc',
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      // POC stack only: delete the table with the stack so teardown is clean.
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const stagingBucket = new s3.Bucket(this, 'ReplayStaging', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      autoDeleteObjects: true,
      removalPolicy: RemovalPolicy.DESTROY,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
        },
      ],
      lifecycleRules: [
        {
          id: 'expire-staged-replays',
          expiration: Duration.days(1),
          abortIncompleteMultipartUploadAfter: Duration.days(1),
        },
      ],
    });

    const decoderLogs = new logs.LogGroup(this, 'DecoderLogs', {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const decoderFn = new lambda.DockerImageFunction(this, 'DecoderFunction', {
      code: lambda.DockerImageCode.fromImageAsset(repoRoot, {
        file: 'Dockerfile.lambda',
        platform: ecr_assets.Platform.LINUX_AMD64,
        ignoreMode: IgnoreMode.DOCKER,
      }),
      architecture: lambda.Architecture.X86_64,
      memorySize: 2048,
      timeout: Duration.seconds(120),
      ephemeralStorageSize: Size.mebibytes(1024),
      logGroup: decoderLogs,
      environment: {
        SMFB_DYNAMODB_TABLE: table.tableName,
        SMFB_DYNAMODB_REGION: Stack.of(this).region,
        SMFB_USER_ID: 'poc',
        SMFB_UPLOAD_BUCKET: stagingBucket.bucketName,
        SMFB_POC_API_KEY: pocApiKey,
        SMFB_PARSER_EXE: '/var/task/parser/ReplayDecoder',
        SMFB_UPLOAD_VERSION: String(uploadVersion),
        SMFB_DECODE_TIMEOUT_MS: '60000',
        DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1',
      },
    });

    table.grantReadWriteData(decoderFn);
    stagingBucket.grantPut(decoderFn, 'uploads/*');
    stagingBucket.grantRead(decoderFn, 'uploads/*');
    stagingBucket.grantDelete(decoderFn, 'uploads/*');

    const functionUrl = decoderFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      cors: {
        allowedOrigins: ['*'],
        allowedHeaders: ['content-type', 'x-smfb-poc-key'],
        allowedMethods: [lambda.HttpMethod.ALL],
        exposedHeaders: ['content-type'],
        maxAge: Duration.minutes(10),
      },
    });

    const webBucket = new s3.Bucket(this, 'WebBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      autoDeleteObjects: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // SPA fallback without touching /api/* error responses: rewrite extension-less
    // viewer paths to /index.html so React Router deep links work on refresh.
    const spaRewrite = new cloudfront.Function(this, 'SpaRewriteFunction', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/' || uri.indexOf('.') !== -1) return request;
  request.uri = '/index.html';
  return request;
}
`),
    });

    const distribution = new cloudfront.Distribution(this, 'WebDistribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: spaRewrite,
          },
        ],
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.FunctionUrlOrigin(functionUrl, {
            readTimeout: Duration.seconds(120),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          compress: false,
        },
      },
    });

    new s3deploy.BucketDeployment(this, 'WebDeployment', {
      sources: [s3deploy.Source.asset(webDist)],
      destinationBucket: webBucket,
      distribution,
      distributionPaths: ['/*'],
      prune: true,
    });

    const budgetNotifications: budgets.CfnBudget.NotificationWithSubscribersProperty[] = [];
    if (props.budgetEmail) {
      const subscribers = [{ subscriptionType: 'EMAIL', address: props.budgetEmail }];
      for (const threshold of [50, 80, 100]) {
        budgetNotifications.push({
          notification: {
            comparisonOperator: 'GREATER_THAN',
            notificationType: 'ACTUAL',
            threshold,
            thresholdType: 'PERCENTAGE',
          },
          subscribers,
        });
      }
      budgetNotifications.push({
        notification: {
          comparisonOperator: 'GREATER_THAN',
          notificationType: 'FORECASTED',
          threshold: 100,
          thresholdType: 'PERCENTAGE',
        },
        subscribers,
      });
    }

    const budget = new budgets.CfnBudget(this, 'PocBudget', {
      budget: {
        budgetName: 'smfb-poc-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.budgetAmountUsd, unit: 'USD' },
      },
      ...(budgetNotifications.length > 0
        ? { notificationsWithSubscribers: budgetNotifications }
        : {}),
    });

    new CfnOutput(this, 'AppUrl', {
      value: `https://${distribution.distributionDomainName}`,
      description: 'CloudFront URL for the POC web app (API is same-origin under /api/*).',
    });
    new CfnOutput(this, 'FunctionUrl', {
      value: functionUrl.url,
      description: 'Base URL for the POC Lambda (routes under /api/*).',
    });
    new CfnOutput(this, 'WebBucketName', { value: webBucket.bucketName });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'StagingBucketName', { value: stagingBucket.bucketName });
    new CfnOutput(this, 'PocApiKeyHeader', { value: 'x-smfb-poc-key' });
    new CfnOutput(this, 'BudgetName', { value: 'smfb-poc-monthly' });
    if (!props.budgetEmail) {
      new CfnOutput(this, 'BudgetNotice', {
        value: 'No budgetEmail context passed; add email subscribers in AWS Budgets or redeploy with -c budgetEmail=you@example.com',
      });
    }
  }
}
