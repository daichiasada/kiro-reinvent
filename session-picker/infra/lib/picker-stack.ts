import * as path from 'node:path';
import {
  Aws,
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
  aws_budgets as budgets,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

export interface PickerStackProps extends StackProps {
  /** Bedrock inference profile id of the recommendation model. */
  readonly modelId: string;
  /** Chat model (default: modelId). Same Lambda and same IAM role, so a different id is added to the allowed resources. */
  readonly chatModelId?: string;
  /** Global cap of model calls per UTC day. Above it, requests get the rules-only result (congested flag). */
  readonly dailyCap: number;
  readonly ipLimit10m: number;
  readonly ipLimitDay: number;
  /** ERGO mode (opt-in per request): model ids, separate daily cap, per-IP limits, concurrent calls. See PICKER_DESIGN.md. */
  readonly ergoModelId: string;
  readonly ergoChatModelId?: string;
  readonly ergoDailyCap: number;
  readonly ipLimitErgoDay: number;
  readonly ipLimitErgo10m: number;
  readonly ergoMaxConcurrent: number;
  readonly reservedConcurrency: number;
  readonly budgetUsd: number;
  readonly budgetEmail?: string;
}

/**
 * Public, unauthenticated session picker. Cost and abuse controls, outermost first:
 * CloudFront (only entry; Function URL is AWS_IAM + OAC), Lambda reserved concurrency, body size cap, per-IP counters
 * (hashed IP, DynamoDB TTL), a global daily cap of model calls with a rules-only fallback, max output tokens, result
 * cache, AWS Budgets alerts. See PICKER_DESIGN.md.
 */
export class PickerStack extends Stack {
  constructor(scope: Construct, id: string, props: PickerStackProps) {
    super(scope, id, props);
    const repoRoot = path.join(__dirname, '..', '..');

    // ---------- Data: counters and cache (TTL) ----------
    const table = new dynamodb.Table(this, 'State', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ---------- API Lambda ----------
    const logGroup = new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY });
    const fn = new nodejs.NodejsFunction(this, 'Recommend', {
      entry: path.join(__dirname, '..', 'lambda', 'recommend.ts'),
      projectRoot: path.join(__dirname, '..'),
      depsLockFilePath: path.join(__dirname, '..', 'package-lock.json'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: Duration.seconds(60), // ERGO calls take up to 40 s; default model calls keep their own 25 s timeout
      reservedConcurrentExecutions: props.reservedConcurrency,
      logGroup,
      environment: {
        TABLE_NAME: table.tableName,
        MODEL_ID: props.modelId,
        CHAT_MODEL_ID: props.chatModelId ?? props.modelId,
        ERGO_MODEL_ID: props.ergoModelId,
        ERGO_CHAT_MODEL_ID: props.ergoChatModelId ?? props.ergoModelId,
        ERGO_DAILY_CAP: String(props.ergoDailyCap),
        IP_LIMIT_ERGO_DAY: String(props.ipLimitErgoDay),
        IP_LIMIT_ERGO_10M: String(props.ipLimitErgo10m),
        ERGO_MAX_CONCURRENT: String(props.ergoMaxConcurrent),
        DAILY_CAP: String(props.dailyCap),
        IP_LIMIT_10M: String(props.ipLimit10m),
        IP_LIMIT_DAY: String(props.ipLimitDay),
        // Salt for IP hashing: the stack's unique id, never logged.
        HASH_SALT: Fn.select(2, Fn.split('/', Aws.STACK_ID)),
      },
      bundling: { minify: true, target: 'node22', loader: { '.bin': 'binary' }, externalModules: ['@aws-sdk/*'] },
    });
    table.grant(fn, 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem');

    // Least privilege: Titan v2, and only the chosen model (inference profile + the foundation models behind it).
    const modelIds = [...new Set([props.modelId, props.chatModelId ?? props.modelId, props.ergoModelId, props.ergoChatModelId ?? props.ergoModelId])];
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'InvokeTitanAndChosenModels',
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:${Aws.PARTITION}:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
          ...modelIds.flatMap((id) => [
            `arn:${Aws.PARTITION}:bedrock:${this.region}:${this.account}:inference-profile/${id}`,
            // Cross-region inference profiles route to the foundation model in each destination region.
            `arn:${Aws.PARTITION}:bedrock:*::foundation-model/${id.replace(/^(us|eu|apac|global)\./, '')}`,
          ]),
        ],
      }),
    );

    const fnUrl = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });

    // ---------- Web: private S3 + CloudFront (OAC) ----------
    const bucket = new s3.Bucket(this, 'Web', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'Headers', {
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'X-Robots-Tag', value: 'noindex, nofollow', override: true },
          { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()', override: true },
        ],
      },
      // No CORS headers are ever sent: the API is same-origin behind /api/*, other origins cannot read responses.
    });

    // Only these viewer headers reach the Lambda. No cookies, no query strings.
    const apiOriginPolicy = new cloudfront.OriginRequestPolicy(this, 'ApiOriginPolicy', {
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList('CloudFront-Viewer-Address', 'Sec-Fetch-Site', 'x-picker-force'),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.none(),
    });

    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'ReInventPicker',
      defaultRootObject: 'index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
        compress: true,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(fnUrl, { readTimeout: Duration.seconds(60) /* maximum without a quota increase */ }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: apiOriginPolicy,
          responseHeadersPolicy: securityHeaders,
        },
      },
    });

    new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [
        s3deploy.Source.asset(path.join(repoRoot, 'web', 'dist')),
        s3deploy.Source.data('robots.txt', 'User-agent: *\nDisallow: /\n'),
      ],
      destinationBucket: bucket,
      distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });

    // ---------- Budgets: 80% and 100% of the monthly limit ----------
    const alerts = new sns.Topic(this, 'BudgetAlerts');
    alerts.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [alerts.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    );
    if (props.budgetEmail) alerts.addSubscription(new subs.EmailSubscription(props.budgetEmail));
    const notification = (threshold: number): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
      notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'PERCENTAGE' },
      subscribers: [
        { subscriptionType: 'SNS', address: alerts.topicArn },
        ...(props.budgetEmail ? [{ subscriptionType: 'EMAIL', address: props.budgetEmail }] : []),
      ],
    });
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'ReInventPicker-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
        costFilters: { Service: ['Amazon Bedrock', 'Amazon DynamoDB', 'AWS Lambda', 'Amazon CloudFront', 'Amazon Simple Storage Service'] },
      },
      notificationsWithSubscribers: [notification(80), notification(100)],
    });

    Tags.of(this).add('app', 'reinvent-picker');

    new CfnOutput(this, 'SiteUrl', { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, 'ChatApiUrl', { value: `https://${distribution.distributionDomainName}/api/chat` });
    new CfnOutput(this, 'ApiUrl', { value: `https://${distribution.distributionDomainName}/api/recommend` });
    new CfnOutput(this, 'BudgetTopicArn', { value: alerts.topicArn });
    new CfnOutput(this, 'FunctionName', { value: fn.functionName });
    new CfnOutput(this, 'LogGroupName', { value: logGroup.logGroupName });
  }
}
