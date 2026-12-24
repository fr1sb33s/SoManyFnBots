import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  IgnoreMode,
  RemovalPolicy,
  SecretValue,
  Size,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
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
  /** Secrets Manager secret containing Google OAuth client_id/client_secret. */
  googleSecretName?: string;
  /**
   * Optional Secrets Manager version ID for the Google OAuth secret. Pinning
   * it changes the CloudFormation template when the secret is rotated, which
   * forces Cognito's identity provider to re-resolve the new client values.
   */
  googleSecretVersion?: string;
  /** Cognito hosted UI domain prefix (must be globally unique in the region). */
  cognitoDomainPrefix?: string;
  /** Optional AWS Budget email recipient. */
  budgetEmail?: string;
  /** Monthly POC budget amount in USD. */
  budgetAmountUsd: number;
}

export class SmfbPocStack extends Stack {
  constructor(scope: Construct, id: string, props: SmfbPocStackProps) {
    super(scope, id, props);

    const uploadVersion = Number(readFileSync(path.join(repoRoot, 'versions.txt'), 'utf8').trim());
    if (!Number.isSafeInteger(uploadVersion) || uploadVersion < 1) {
      throw new Error('versions.txt must contain a positive integer.');
    }

    const webDist = path.join(repoRoot, 'web', 'dist');
    if (!existsSync(path.join(webDist, 'index.html'))) {
      throw new Error(
        'web/dist is missing. Build the frontend first: npm run build -w web (or npm run build:web from infra).',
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

    const cognitoDomainPrefix = props.cognitoDomainPrefix?.trim() || `smfb-poc-${this.account}`;
    const googleSecretName = props.googleSecretName?.trim() || 'google-oauth-client';
    const googleSecretVersion = props.googleSecretVersion?.trim() || undefined;
    const cognitoClientIdParameterName = '/smfb-poc/cognito-client-id';

    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'so-many-fn-bots-poc-users',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const userPoolDomain = userPool.addDomain('HostedDomain', {
      cognitoDomain: { domainPrefix: cognitoDomainPrefix },
    });

    // Reference the secret by NAME (not partial ARN). Secrets Manager dynamic
    // references using a partial ARN can fail with ResourceNotFoundException.
    const secretOptions = (jsonField: string) => ({
      jsonField,
      ...(googleSecretVersion ? { versionId: googleSecretVersion } : {}),
    });
    const googleProvider = new cognito.UserPoolIdentityProviderGoogle(this, 'GoogleProvider', {
      userPool,
      clientId: SecretValue.secretsManager(googleSecretName, secretOptions('client_id')).unsafeUnwrap(),
      clientSecretValue: SecretValue.secretsManager(googleSecretName, secretOptions('client_secret')),
      scopes: ['openid', 'profile', 'email'],
      attributeMapping: {
        email: cognito.ProviderAttribute.GOOGLE_EMAIL,
      },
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
        SMFB_COGNITO_USER_POOL_ID: userPool.userPoolId,
        SMFB_COGNITO_DOMAIN: userPoolDomain.baseUrl(),
        SMFB_COGNITO_CLIENT_ID_PARAM: cognitoClientIdParameterName,
        SMFB_COGNITO_REGION: Stack.of(this).region,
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
        allowedHeaders: ['content-type', 'authorization'],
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

    const appBaseUrl = `https://${distribution.distributionDomainName}`;
    const callbackUrl = `${appBaseUrl}/auth/callback`;
    const userPoolClient = userPool.addClient('WebClient', {
      userPoolClientName: 'so-many-fn-bots-web',
      generateSecret: false,
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.GOOGLE],
      authFlows: { userSrp: false, userPassword: false, custom: false },
      oAuth: {
        flows: { authorizationCodeGrant: true, implicitCodeGrant: false },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        // The loopback callback lets the desktop upload agent sign in via
        // OAuth authorization code + PKCE without a client secret.
        callbackUrls: [callbackUrl, 'http://localhost:53682/callback'],
        logoutUrls: [`${appBaseUrl}/`],
        defaultRedirectUri: callbackUrl,
      },
    });
    userPoolClient.node.addDependency(googleProvider);

    new ssm.StringParameter(this, 'CognitoClientIdParameter', {
      parameterName: cognitoClientIdParameterName,
      stringValue: userPoolClient.userPoolClientId,
      description: 'Cognito web app client ID for So Many Fn Bots POC',
    });

    // The client ID is only known after the CloudFront distribution exists, so
    // the Lambda reads it from SSM at runtime (avoids a CloudFormation cycle).
    // Use a standalone policy so Lambda does not depend on the SSM parameter.
    const cognitoClientIdArn = Stack.of(this).formatArn({
      service: 'ssm',
      resource: 'parameter',
      resourceName: cognitoClientIdParameterName.replace(/^\//, ''),
    });
    const cognitoClientIdPolicy = new iam.Policy(this, 'CognitoClientIdParamRead', {
      statements: [
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [cognitoClientIdArn],
        }),
      ],
    });
    if (decoderFn.role) cognitoClientIdPolicy.attachToRole(decoderFn.role);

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
      value: appBaseUrl,
      description: 'CloudFront URL for the POC web app (sign in with Google; API is under /api/*).',
    });
    new CfnOutput(this, 'FunctionUrl', {
      value: functionUrl.url,
      description: 'Base URL for the POC Lambda (routes under /api/*; requires Cognito bearer token).',
    });
    new CfnOutput(this, 'WebBucketName', { value: webBucket.bucketName });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'StagingBucketName', { value: stagingBucket.bucketName });
    new CfnOutput(this, 'CognitoDomain', { value: userPoolDomain.baseUrl() });
    new CfnOutput(this, 'CognitoClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'CognitoUserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'GoogleRedirectUri', {
      value: `${userPoolDomain.baseUrl()}/oauth2/idpresponse`,
      description: 'Authorized redirect URI to use in the Google OAuth client.',
    });
    new CfnOutput(this, 'GoogleOAuthSecretName', { value: googleSecretName });
    new CfnOutput(this, 'BudgetName', { value: 'smfb-poc-monthly' });
    if (!props.budgetEmail) {
      new CfnOutput(this, 'BudgetNotice', {
        value: 'No budgetEmail context passed; add email subscribers in AWS Budgets or redeploy with -c budgetEmail=you@example.com',
      });
    }
  }
}
