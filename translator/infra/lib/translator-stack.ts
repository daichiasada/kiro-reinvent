import * as path from 'node:path';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cognito as cognito,
  aws_cognito_identitypool as identitypool,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_location as location,
  aws_logs as logs,
  custom_resources as cr,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { ORIENT_REWRITE_CODE } from './orient-rewrite';

export interface TranslatorStackProps extends StackProps {
  /** Bedrock inference profile ID used for the camera "AI explain" feature. */
  readonly modelId: string;
  /** Managed Bedrock knowledge base (aws.amazon.com/jp crawl) used by the 質問 tab. */
  readonly knowledgeBaseId: string;
  /** Date (YYYY-MM-DD) of the last crawl, shown in the app. */
  readonly knowledgeBaseCrawledAt: string;
  /** Model that writes the cited 質問 answers in the ask Lambda (see ASK_ARCHITECTURE.md). */
  readonly askAnswerModelId: string;
  /** Model that turns a re:Voice utterance into an action (browser, Converse tool use; VOICE_DESIGN.md). */
  readonly voiceModelId: string;
  /** Nova Micro inference profile used by the simultaneous-interpretation engine. */
  readonly simModelId?: string;
  /** Model for finished conversation utterances (Claude Haiku 4.5; chosen in TRANSLATION_QUALITY.md). */
  readonly convModelId?: string;
}

/**
 * Serverless backend for the re:Invent translator PWA.
 *
 * The browser calls AWS AI services directly with short-lived credentials
 * from a Cognito identity pool. Only signed-in users get credentials, and
 * the authenticated role is limited to the handful of actions the app uses.
 */
export class TranslatorStack extends Stack {
  constructor(scope: Construct, id: string, props: TranslatorStackProps) {
    super(scope, id, props);

    // ---------- Auth: user pool (admin-created users only) ----------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 12 },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const userPoolClient = userPool.addClient('WebClient', {
      authFlows: { userSrp: true },
      generateSecret: false,
      preventUserExistenceErrors: true,
      // Keep the user signed in for the whole conference week.
      refreshTokenValidity: Duration.days(14),
    });

    const identityPool = new identitypool.IdentityPool(this, 'IdentityPool', {
      allowUnauthenticatedIdentities: false,
      authenticationProviders: {
        userPools: [
          new identitypool.UserPoolAuthenticationProvider({ userPool, userPoolClient }),
        ],
      },
    });

    // ---------- Least-privilege permissions for signed-in users ----------
    const role = identityPool.authenticatedRole;
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'RealtimeSpeechAndText',
        // These actions do not support resource-level permissions.
        actions: [
          'transcribe:StartStreamTranscriptionWebSocket',
          'translate:TranslateText',
          'polly:SynthesizeSpeech',
          'rekognition:DetectText',
        ],
        resources: ['*'],
      }),
    );

    // Cross-Region inference profile: allow the profile itself and the
    // underlying foundation model in every Region the profile routes to.
    const foundationModelId = props.modelId.replace(/^(us|global|eu|jp|apac|au|ca)\./, '');
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockExplainImage',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${props.modelId}`,
          `arn:aws:bedrock:*::foundation-model/${foundationModelId}`,
        ],
      }),
    );

    // Recommendations: embed the user's interest text (256-dim Titan v2). Authenticated role only.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockEmbedInterests',
        actions: ['bedrock:InvokeModel'],
        resources: [`arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`],
      }),
    );

    // re:Voice intent: one non-streaming Converse call per utterance (Claude Haiku 4.5 inference profile).
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockVoiceIntent',
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${props.voiceModelId}`,
          `arn:aws:bedrock:*::foundation-model/${props.voiceModelId.replace(/^(us|global|eu|jp|apac|au|ca)\./, '')}`,
        ],
      }),
    );

    // Trip timeline AI draft: streaming Converse (needs the streaming action too) on the same Haiku 4.5 profile as re:Voice.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockTimelineDraft',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${props.voiceModelId}`,
          `arn:aws:bedrock:*::foundation-model/${props.voiceModelId.replace(/^(us|global|eu|jp|apac|au|ca)\./, '')}`,
        ],
      }),
    );

    // Simultaneous interpretation: streaming Nova Micro translation per phrase.
    const simModelId = props.simModelId ?? 'us.amazon.nova-micro-v1:0';
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockSimTranslate',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${simModelId}`,
          `arn:aws:bedrock:*::foundation-model/${simModelId.replace(/^(us|global|eu|jp|apac|au|ca)\./, '')}`,
        ],
      }),
    );

    // Conversation tab: one non-streaming Converse call per finished utterance (Amazon Translate is the fallback).
    const convModelId = props.convModelId ?? 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockConvTranslate',
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${convModelId}`,
          `arn:aws:bedrock:*::foundation-model/${convModelId.replace(/^(us|global|eu|jp|apac|au|ca)\./, '')}`,
        ],
      }),
    );

    // 質問 (RAG) no longer runs in the browser: the ask Lambda below calls the knowledge base
    // and the AWS Knowledge MCP Server, so the browser role has no bedrock:Retrieve permission.

    // ---------- Team location sharing ----------
    // pk = Cognito identity ID (owner), sk = "pos#<ts>" | "PROFILE".
    // GSI "byTime" (g, ts) lets every member read the whole team in one Query.
    // Position items expire via TTL using the client-written `expiresAt` (the client also hides
    // anything older than its 30-day retention window). The attribute itself is unchanged.
    const locationTable = new dynamodb.TableV2(this, 'LocationTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: 'expiresAt',
      globalSecondaryIndexes: [
        {
          indexName: 'byTime',
          partitionKey: { name: 'g', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'ts', type: dynamodb.AttributeType.NUMBER },
        },
      ],
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Each user may only write/delete items in their own partition.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LocationWriteOwnItems',
        actions: ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem', 'dynamodb:Query'],
        resources: [locationTable.tableArn],
        conditions: {
          'ForAllValues:StringEquals': {
            'dynamodb:LeadingKeys': ['${cognito-identity.amazonaws.com:sub}'],
            'dynamodb:Attributes': ['pk', 'sk', 'g', 'ts', 'expiresAt', 'kind', 'name', 'color', 'lat', 'lng', 'acc', 'venue', 'mapId', 'x', 'y', 'note'],
          },
        },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LocationReadTeam',
        actions: ['dynamodb:Query'],
        resources: [`${locationTable.tableArn}/index/byTime`],
      }),
    );

    // Floor-map screenshots shared within the team (private bucket).
    const floorBucket = new s3.Bucket(this, 'FloorMapBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [{ expiration: Duration.days(30) }],
    });
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'FloorMapsReadWrite',
        actions: ['s3:GetObject', 's3:PutObject'],
        resources: [floorBucket.arnForObjects('floormaps/*')],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'FloorMapsList',
        actions: ['s3:ListBucket'],
        resources: [floorBucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['floormaps/*'] } },
      }),
    );

    // Opt-in cloud backup of the on-device data (see web/src/lib/backup.ts). Kept after a stack delete; no expiry.
    const backupBucket = new s3.Bucket(this, 'BackupBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { noncurrentVersionExpiration: Duration.days(30) },
        // ハンズオンの写真の受け渡し (web/src/lib/handson/handoff.ts): tagged handoff=1, so the backup itself is never expired.
        // Keep the 14 days in sync with HANDOFF_TTL_DAYS.
        { id: 'HandsOnHandoffExpiry', tagFilters: { handoff: '1' }, expiration: Duration.days(14) },
      ],
    });
    // Each signed-in user can reach only backup/<their own identity id>/.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BackupOwnPrefix',
        actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
        resources: [backupBucket.arnForObjects('backup/${cognito-identity.amazonaws.com:sub}/*')],
      }),
    );
    // Hand-off photos carry a tag (the lifecycle rule above matches it); tagging is allowed only under the user's own handson/.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BackupHandoffTagging',
        actions: ['s3:PutObjectTagging'],
        resources: [backupBucket.arnForObjects('backup/${cognito-identity.amazonaws.com:sub}/handson/*')],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BackupOwnPrefixList',
        actions: ['s3:ListBucket'],
        resources: [backupBucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['backup/${cognito-identity.amazonaws.com:sub}/*'] } },
      }),
    );

    // ---------- 共有リンク (Issue #4): read-only snapshot link for a few named people ----------
    // pk = owner's Cognito identity id, sk = shareId (random uuid). byShareId GSI lets the public read Lambda
    // resolve a shareId without knowing the owner. Kept after a stack delete, like the backup bucket: a share link
    // someone still has open should not silently break because of an unrelated deploy.
    const shareTable = new dynamodb.TableV2(this, 'ShareTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [{ indexName: 'byShareId', partitionKey: { name: 'byShareId', type: dynamodb.AttributeType.STRING } }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const shareBucket = new s3.Bucket(this, 'ShareBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // The signed-in browser may only touch its own identity's rows/objects (publish, list, revoke).
    // The public read Lambda below gets its OWN separate role; it never uses this one.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ShareOwnRows',
        actions: ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:Query'],
        resources: [shareTable.tableArn],
        conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['${cognito-identity.amazonaws.com:sub}'] } },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ShareOwnObjects',
        actions: ['s3:PutObject', 's3:DeleteObject'],
        resources: [shareBucket.arnForObjects('share/*')],
      }),
    );

    const shareFn = new nodejs.NodejsFunction(this, 'ShareFn', {
      entry: path.join(__dirname, '../lambda/share/index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      reservedConcurrentExecutions: 10,
      logGroup: new logs.LogGroup(this, 'ShareFnLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { SHARE_TABLE: shareTable.tableName, SHARE_BUCKET: shareBucket.bucketName },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    shareFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareReadByShareId', actions: ['dynamodb:Query'], resources: [`${shareTable.tableArn}/index/byShareId`] }));
    // 参照モード (Issue #35): view counter and passcode lockout counters on the record being served. No Put/Delete.
    // Only the counters the Lambda writes (views, lastViewedAt, and the passcode attempt budget failCount/failSince); it can
    // not touch revoked, passHash, expiresAt... even if compromised. dynamodb:Attributes requires ReturnValues to be one of
    // NONE / UPDATED_OLD / UPDATED_NEW (the Lambda uses UPDATED_NEW). `pk` and `sk` (the key) are listed because DynamoDB counts the key attributes of the request, and the conditions say
    // attribute_exists(pk) (IAM counts attributes named in a ConditionExpression); a key attribute can not be updated anyway.
    shareFn.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ShareCountViews', actions: ['dynamodb:UpdateItem'], resources: [shareTable.tableArn],
      conditions: {
        'ForAllValues:StringEquals': { 'dynamodb:Attributes': ['pk', 'sk', 'views', 'lastViewedAt', 'failCount', 'failSince'] },
        StringEqualsIfExists: { 'dynamodb:Select': 'SPECIFIC_ATTRIBUTES', 'dynamodb:ReturnValues': ['NONE', 'UPDATED_OLD', 'UPDATED_NEW'] },
      },
    }));
    shareFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareReadObjects', actions: ['s3:GetObject'], resources: [shareBucket.arnForObjects('share/*')] }));
    // AWS_IAM + CloudFront Origin Access Control: only CloudFront (not a bare caller) can invoke this URL, but
    // CloudFront itself needs no viewer credentials, so the public internet reaches it with a plain GET.
    const shareFnUrl = shareFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });

    // ---------- 同期するReadOnly共有: projection published at cloud-sync time (REFERENCE_MODE.md, SHARE_SYNC_DESIGN.md) ----------
    // New, separate resources: the legacy ShareFn/ShareTable/ShareBucket and the BackupBucket stay as they are, so a Lambda
    // that serves the projection can never see a legacy snapshot or a backup (which may hold hidden items and the trash).
    // Table: pk = owner's Cognito identity id; sk = `share:<shareId>` | `ai:<tokenId>` | `proj` (the pointer to the current
    // sync). GSIs: byShareId (human share lookup) and byAiHash (AI token lookup, sha256 hex).
    const shareSyncTable = new dynamodb.TableV2(this, 'ShareSyncTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [
        { indexName: 'byShareId', partitionKey: { name: 'byShareId', type: dynamodb.AttributeType.STRING } },
        { indexName: 'byAiHash', partitionKey: { name: 'byAiHash', type: dynamodb.AttributeType.STRING } },
      ],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Objects: sync/<identityId>/<syncId>/{manifest.json, days/<date>.json}; photos sync/<identityId>/photos/<hash>.jpg.
    const shareSyncBucket = new s3.Bucket(this, 'ShareSyncBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // The signed-in browser may only touch its own identity's rows and objects (publish, switch the pointer, manage shares).
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ShareSyncOwnRows',
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:Query'],
        resources: [shareSyncTable.tableArn],
        conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['${cognito-identity.amazonaws.com:sub}'] } },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ShareSyncOwnObjects',
        actions: ['s3:PutObject', 's3:DeleteObject', 's3:GetObject'],
        resources: [shareSyncBucket.arnForObjects('sync/${cognito-identity.amazonaws.com:sub}/*')],
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ShareSyncOwnList',
        actions: ['s3:ListBucket'],
        resources: [shareSyncBucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['sync/${cognito-identity.amazonaws.com:sub}/*'] } },
      }),
    );

    shareSyncBucket.addCorsRule({
      allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.DELETE, s3.HttpMethods.HEAD],
      // Same reason as ShareBucket: appOrigin would create a dependency cycle once the sync-share Lambda is behind the distribution.
      allowedOrigins: ['https://*.cloudfront.net'],
      allowedHeaders: ['*'],
      exposedHeaders: ['ETag'],
      maxAge: 3600,
    });

    // Public read Lambda for synced shares. Its OWN role: Query on the sync table GSIs, GetItem/UpdateItem on that table,
    // GetObject on sync/* of the sync bucket. No permission on BackupBucket, ShareBucket or ShareTable (legacy).
    const shareSyncFn = new nodejs.NodejsFunction(this, 'ShareSyncFn', {
      entry: path.join(__dirname, '../lambda/sharesync/handler.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 10,
      logGroup: new logs.LogGroup(this, 'ShareSyncFnLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { SHARE_SYNC_TABLE: shareSyncTable.tableName, SHARE_SYNC_BUCKET: shareSyncBucket.bucketName },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    shareSyncFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareSyncFindShare', actions: ['dynamodb:Query'], resources: [`${shareSyncTable.tableArn}/index/byShareId`] }));
    // AI Markdown / llms.txt (token in the path): the token row is found by its SHA-256 through byAiHash.
    shareSyncFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareSyncFindAiToken', actions: ['dynamodb:Query'], resources: [`${shareSyncTable.tableArn}/index/byAiHash`] }));
    shareSyncFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareSyncReadRows', actions: ['dynamodb:GetItem'], resources: [shareSyncTable.tableArn] }));
    // Only the counters the Lambdas write (the ShareCountViews list plus lastUsedAt of an AI token); they cannot touch revoked, passHash, expiresAt.
    const syncCounters = (sid: string) => new iam.PolicyStatement({
      sid, actions: ['dynamodb:UpdateItem'], resources: [shareSyncTable.tableArn],
      conditions: {
        'ForAllValues:StringEquals': { 'dynamodb:Attributes': ['pk', 'sk', 'views', 'lastViewedAt', 'failCount', 'failSince', 'lastUsedAt'] },
        StringEqualsIfExists: { 'dynamodb:Select': 'SPECIFIC_ATTRIBUTES', 'dynamodb:ReturnValues': ['NONE', 'UPDATED_OLD', 'UPDATED_NEW'] },
      },
    });
    shareSyncFn.addToRolePolicy(syncCounters('ShareSyncCounters'));
    shareSyncFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'ShareSyncReadObjects', actions: ['s3:GetObject'], resources: [shareSyncBucket.arnForObjects('sync/*')] }));
    const shareSyncFnUrl = shareSyncFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });

    // Read-only MCP over the projection (AI_ACCESS.md). A sibling of the sync share Lambda with its OWN role and the same narrow
    // permissions (projection and table only). The old McpFn (backup reader) is left as it is. AuthType NONE: the AI token
    // (`rts_...`) is checked in the Lambda, like McpFn, because OAC would replace the Authorization header.
    const mcpShareFn = new nodejs.NodejsFunction(this, 'McpShareFn', {
      entry: path.join(__dirname, '../lambda/mcp-share/handler.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 3,
      logGroup: new logs.LogGroup(this, 'McpShareFnLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { SHARE_SYNC_TABLE: shareSyncTable.tableName, SHARE_SYNC_BUCKET: shareSyncBucket.bucketName },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    mcpShareFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'McpShareFindToken', actions: ['dynamodb:Query'], resources: [`${shareSyncTable.tableArn}/index/byAiHash`, `${shareSyncTable.tableArn}/index/byShareId`] }));
    mcpShareFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'McpShareReadRows', actions: ['dynamodb:GetItem'], resources: [shareSyncTable.tableArn] }));
    mcpShareFn.addToRolePolicy(syncCounters('McpShareTouchToken'));
    mcpShareFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'McpShareReadProjection', actions: ['s3:GetObject'], resources: [shareSyncBucket.arnForObjects('sync/*')] }));
    const mcpShareFnUrl = mcpShareFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // ---------- MCP (read-only, personal access token) for Kiro / Claude: see MCP_DESIGN.md and lambda/mcp ----------
    // pk = owner's Cognito identity id, sk = tokenId. Only the SHA-256 hex of a token is stored (GSI byHash).
    const mcpTable = new dynamodb.TableV2(this, 'McpTokenTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [{ indexName: 'byHash', partitionKey: { name: 'hash', type: dynamodb.AttributeType.STRING } }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // The signed-in browser mints, lists and revokes only its own identity's tokens. Not the GSI (no LeadingKeys match there).
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'McpTokensOwnRows',
        actions: ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:Query'],
        resources: [mcpTable.tableArn],
        conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['${cognito-identity.amazonaws.com:sub}'] } },
      }),
    );
    const mcpFn = new nodejs.NodejsFunction(this, 'McpFn', {
      entry: path.join(__dirname, '../lambda/mcp/handler.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 3,
      logGroup: new logs.LogGroup(this, 'McpFnLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { MCP_TABLE: mcpTable.tableName, BACKUP_BUCKET: backupBucket.bucketName },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    mcpFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'McpFindToken', actions: ['dynamodb:Query'], resources: [`${mcpTable.tableArn}/index/byHash`] }));
    // lastUsedAt only (key attributes pk/sk are counted by IAM because the request names them).
    mcpFn.addToRolePolicy(new iam.PolicyStatement({
      sid: 'McpTouchToken', actions: ['dynamodb:UpdateItem'], resources: [mcpTable.tableArn],
      conditions: {
        'ForAllValues:StringEquals': { 'dynamodb:Attributes': ['pk', 'sk', 'lastUsedAt'] },
        StringEqualsIfExists: { 'dynamodb:Select': 'SPECIFIC_ATTRIBUTES', 'dynamodb:ReturnValues': ['NONE', 'UPDATED_OLD', 'UPDATED_NEW'] },
      },
    }));
    // data.json only (never the photos); the Lambda builds the key from the stored identity id.
    mcpFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'McpReadBackupJson', actions: ['s3:GetObject'], resources: [backupBucket.arnForObjects('backup/*/data.json')] }));
    // AuthType NONE: the bearer token is checked in the Lambda (CloudFront OAC would replace the Authorization header).
    const mcpFnUrl = mcpFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // ---------- Hosting: private S3 + CloudFront (HTTPS is required for mic/camera) ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'Headers', {
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: 'Permissions-Policy',
            value: 'camera=(self), microphone=(self), screen-wake-lock=(self)',
            override: true,
          },
        ],
      },
    });

    // 参照モード (Issue #35): the shared policy above forces strict-origin-when-cross-origin (override: true), which
    // replaced the Lambda's own no-referrer on /share-api/*. This additive policy is used for that path only.
    const shareApiHeaders = new cloudfront.ResponseHeadersPolicy(this, 'ShareApiHeaders', {
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
      },
      customHeadersBehavior: { customHeaders: [{ header: 'X-Robots-Tag', value: 'noindex, nofollow', override: true }] },
    });

    // re:Voice lives at /voice/ (dist/voice/index.html). Page paths under /voice/ get the voice index;
    // files (a '.' in the last segment) and every other path pass through unchanged, so the
    // 403/404 -> /index.html fallback below still serves re:Translate everywhere else.
    const voiceRewrite = new cloudfront.Function(this, 'VoiceRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: 're:Voice: /voice -> /voice/, /voice/<page> -> /voice/index.html',
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/voice') {
    // Keep the query string (re-encoded, so the Location header only holds URL-safe characters).
    var enc = function (s) {
      try { s = decodeURIComponent(s); } catch (e) {}
      return encodeURIComponent(s);
    };
    var parts = [];
    var qs = request.querystring;
    Object.keys(qs).forEach(function (k) {
      var vals = qs[k].multiValue ? qs[k].multiValue.map(function (m) { return m.value; }) : [qs[k].value];
      vals.forEach(function (v) { parts.push(enc(k) + (v === '' ? '' : '=' + enc(v))); });
    });
    var location = '/voice/' + (parts.length ? '?' + parts.join('&') : '');
    return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: location } } };
  }
  if (uri.indexOf('/voice/') === 0) {
    var last = uri.substring(uri.lastIndexOf('/') + 1);
    if (last.indexOf('.') === -1) request.uri = '/voice/index.html';
  }
  return request;
}`),
    });
    // 共有リンク viewer at /share/ (dist/share/index.html, no Cognito; the shareId lives in the URL hash so it
    // never reaches this function or any server log). Same rewrite shape as /voice/.
    const shareRewrite = new cloudfront.Function(this, 'ShareRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: '共有リンク: /share -> /share/, /share/<page> -> /share/index.html',
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/share') return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: '/share/' } } };
  if (uri.indexOf('/share/') === 0) {
    var last = uri.substring(uri.lastIndexOf('/') + 1);
    if (last.indexOf('.') === -1) request.uri = '/share/index.html';
  }
  return request;
}`),
    });

    // 同期するReadOnly共有 viewer at /ref/ (dist/ref/index.html, no Cognito; the shareId lives in the URL hash). It has its own
    // behavior so the legacy VoiceRewrite / ShareRewrite functions stay exactly as they are.
    const refRewrite = new cloudfront.Function(this, 'RefRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: '同期するReadOnly共有: /ref -> /ref/, /ref/<page> -> /ref/index.html',
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/ref') return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: '/ref/' } } };
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) request.uri = '/ref/index.html';
  return request;
}`),
    });
    // TEMPORARY re:Orient tool at /orient/ (see PHOTO_ORIENT_TOOL.md). Own function so the legacy rewrites stay untouched.
    const orientRewrite = new cloudfront.Function(this, 'OrientRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: '一時ツール re:Orient: /orient -> /orient/, /orient/<page> -> /orient/index.html',
      code: cloudfront.FunctionCode.fromInline(ORIENT_REWRITE_CODE),
    });
    const siteOrigin = origins.S3BucketOrigin.withOriginAccessControl(siteBucket);

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [
          { function: voiceRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
          { function: shareRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      defaultRootObject: 'index.html',
      additionalBehaviors: {
        // Unauthenticated read for a published 共有リンク. No cookies/query strings reach the Lambda; the shareId
        // is a path segment the client fills in from the URL hash fragment at request time.
        '/share-api/*': {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(shareFnUrl),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: shareApiHeaders,
        },
        // 同期するReadOnly共有: public read API (passcode in the x-share-code header, no cookies or query strings).
        '/share-sync-api/*': {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(shareSyncFnUrl),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: shareApiHeaders,
        },
        '/ref': {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: shareApiHeaders,
          functionAssociations: [{ function: refRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
        '/ref/*': {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: shareApiHeaders,
          functionAssociations: [{ function: refRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
        '/orient': {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          responseHeadersPolicy: shareApiHeaders,
          functionAssociations: [{ function: orientRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
        '/orient/*': {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          responseHeadersPolicy: shareApiHeaders,
          functionAssociations: [{ function: orientRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
      },
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.seconds(0),
      })),
    });

    const appOrigin = `https://${distribution.distributionDomainName}`;
    backupBucket.addCorsRule({
      allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.DELETE, s3.HttpMethods.HEAD],
      allowedOrigins: [appOrigin],
      allowedHeaders: ['*'],
      exposedHeaders: ['ETag'],
      maxAge: 3600,
    });
    floorBucket.addCorsRule({
      allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.HEAD],
      allowedOrigins: [appOrigin],
      allowedHeaders: ['*'],
      exposedHeaders: ['ETag'],
      maxAge: 3600,
    });
    shareBucket.addCorsRule({
      allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.DELETE, s3.HttpMethods.HEAD],
      // GET: the viewer fetches v2 snapshots through a 5 minute presigned URL (参照モード, Issue #35).
      // appOrigin can't be referenced here: ShareBucket -> Distribution -> ShareFn URL -> ShareFn -> ShareBucket would be a
      // dependency cycle. Uploads use presigned URLs, so the signature is the real access control.
      allowedOrigins: ['https://*.cloudfront.net'],
      allowedHeaders: ['*'],
      exposedHeaders: ['ETag'],
      maxAge: 3600,
    });

    // ---------- 質問: grounded answers from AWS docs (Knowledge MCP) + the aws.amazon.com/jp KB ----------
    // The MCP server sends no CORS headers, so a Lambda proxies the whole pipeline and streams
    // NDJSON back through a Function URL that only signed (SigV4) requests can call.
    const askLogs = new logs.LogGroup(this, 'AskFnLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const askFn = new nodejs.NodejsFunction(this, 'AskFn', {
      entry: path.join(__dirname, '../lambda/ask/index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      // I/O bound: 143 MB used in 17 measured invocations.
      memorySize: 512,
      timeout: Duration.seconds(60),
      // Caps concurrent (and therefore billed) executions if a credential is abused.
      reservedConcurrentExecutions: 10,
      logGroup: askLogs,
      environment: {
        MODEL_ID: props.modelId,
        ANSWER_MODEL_ID: props.askAnswerModelId,
        KNOWLEDGE_BASE_ID: props.knowledgeBaseId,
      },
      // Bundle the AWS SDK (the KB managedSearchConfiguration needs a recent client).
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    const modelArns = (id: string) => [
      `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${id}`,
      `arn:aws:bedrock:*::foundation-model/${id.replace(/^(us|global|eu|jp|apac|au|ca)\./, '')}`,
    ];
    askFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AskModels',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [...modelArns(props.modelId), ...modelArns(props.askAnswerModelId)],
      }),
    );
    askFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AskKnowledgeBase',
        actions: ['bedrock:Retrieve'],
        resources: [`arn:aws:bedrock:${this.region}:${this.account}:knowledge-base/${props.knowledgeBaseId}`],
      }),
    );
    const askUrl = askFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.AWS_IAM,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
      cors: {
        allowedOrigins: [appOrigin],
        allowedMethods: [lambda.HttpMethod.POST],
        allowedHeaders: ['authorization', 'content-type', 'x-amz-date', 'x-amz-security-token', 'x-amz-content-sha256'],
        maxAge: Duration.hours(1),
      },
    });
    // Function URLs with AWS_IAM need both actions; scope both to this function and to URL calls.
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'AskInvokeUrl',
        actions: ['lambda:InvokeFunctionUrl'],
        resources: [askFn.functionArn],
        conditions: { StringEquals: { 'lambda:FunctionUrlAuthType': 'AWS_IAM' } },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'AskInvokeViaUrl',
        actions: ['lambda:InvokeFunction'],
        resources: [askFn.functionArn],
        conditions: { Bool: { 'lambda:InvokedViaFunctionUrl': 'true' } },
      }),
    );

    // ---------- 重複写真の検出 (Issue #39): reads data.json, writes only dedupe/report.json, never deletes ----------
    const dedupeFn = new nodejs.NodejsFunction(this, 'DedupeFn', {
      entry: path.join(__dirname, '../lambda/dedupe/index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(30),
      reservedConcurrentExecutions: 2,
      logGroup: new logs.LogGroup(this, 'DedupeFnLogs', { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      environment: {
        BACKUP_BUCKET: backupBucket.bucketName,
        IDENTITY_POOL_ID: identityPool.identityPoolId,
        USER_POOL_PROVIDER: `cognito-idp.${this.region}.amazonaws.com/${userPool.userPoolId}`,
      },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    dedupeFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DedupeReadBackupJson', actions: ['s3:GetObject'], resources: [backupBucket.arnForObjects('backup/*/data.json')] }));
    // ListBucket (limited to the data.json key) makes a missing backup a 404 NoSuchKey instead of AccessDenied.
    dedupeFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DedupeListForMissing', actions: ['s3:ListBucket'], resources: [backupBucket.bucketArn], conditions: { StringLike: { 's3:prefix': 'backup/*/data.json' } } }));
    dedupeFn.addToRolePolicy(new iam.PolicyStatement({ sid: 'DedupeWriteReport', actions: ['s3:PutObject'], resources: [backupBucket.arnForObjects('backup/*/dedupe/report.json')] }));
    const dedupeUrl = dedupeFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.AWS_IAM,
      cors: {
        allowedOrigins: [appOrigin],
        allowedMethods: [lambda.HttpMethod.POST],
        allowedHeaders: ['authorization', 'content-type', 'x-amz-date', 'x-amz-security-token', 'x-amz-content-sha256', 'x-id-token'],
        maxAge: Duration.hours(1),
      },
    });
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'DedupeInvokeUrl',
        actions: ['lambda:InvokeFunctionUrl'],
        resources: [dedupeFn.functionArn],
        conditions: { StringEquals: { 'lambda:FunctionUrlAuthType': 'AWS_IAM' } },
      }),
    );
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'DedupeInvokeViaUrl',
        actions: ['lambda:InvokeFunction'],
        resources: [dedupeFn.functionArn],
        conditions: { Bool: { 'lambda:InvokedViaFunctionUrl': 'true' } },
      }),
    );

    // Amazon Location map tiles via an API key that only works from this site.
    const mapKey = new location.CfnAPIKey(this, 'MapKey', {
      keyName: `${this.stackName}-map`,
      noExpiry: true,
      restrictions: {
        allowActions: ['geo-maps:GetTile', 'geo-maps:GetStaticMap'],
        allowResources: [`arn:aws:geo-maps:${this.region}::provider/default`],
        allowReferers: [`${appOrigin}/*`],
      },
    });
    // The key value is not a CloudFormation attribute; read it once at deploy time.
    const mapKeyValue = new cr.AwsCustomResource(this, 'MapKeyValue', {
      onUpdate: {
        service: 'Location',
        action: 'describeKey',
        parameters: { KeyName: mapKey.keyName },
        physicalResourceId: cr.PhysicalResourceId.of(mapKey.keyName),
        outputPaths: ['Key'],
      },
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: [mapKey.attrArn] }),
      installLatestAwsSdk: false,
    });
    mapKeyValue.node.addDependency(mapKey);

    new s3deploy.BucketDeployment(this, 'DeploySite', {
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
      sources: [
        s3deploy.Source.asset(path.join(__dirname, '../../web/dist')),
        // Runtime config read by the SPA at startup (no secrets here).
        s3deploy.Source.jsonData('config.json', {
          region: this.region,
          userPoolId: userPool.userPoolId,
          userPoolClientId: userPoolClient.userPoolClientId,
          identityPoolId: identityPool.identityPoolId,
          modelId: props.modelId,
          embedModelId: 'amazon.titan-embed-text-v2:0',
          locationTable: locationTable.tableName,
          floorMapBucket: floorBucket.bucketName,
          backupBucket: backupBucket.bucketName,
          shareBucket: shareBucket.bucketName,
          shareTable: shareTable.tableName,
          shareSyncBucket: shareSyncBucket.bucketName,
          shareSyncTable: shareSyncTable.tableName,
          mcpShareUrl: mcpShareFnUrl.url,
          mcpTable: mcpTable.tableName,
          mcpUrl: mcpFnUrl.url,
          knowledgeBaseId: props.knowledgeBaseId,
          knowledgeBaseCrawledAt: props.knowledgeBaseCrawledAt,
          askUrl: askUrl.url,
          dedupeUrl: dedupeUrl.url,
          voiceModelId: props.voiceModelId,
          simModelId,
          convModelId,
          mapStyleUrl: `https://maps.geo.${this.region}.amazonaws.com/v2/styles/Standard/descriptor?color-scheme=Dark&key=${mapKeyValue.getResponseField('Key')}`,
        }),
      ],
    });

    new CfnOutput(this, 'AppUrl', { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'Region', { value: this.region });
    new CfnOutput(this, 'AskUrl', { value: askUrl.url });
    new CfnOutput(this, 'McpUrl', { value: mcpFnUrl.url });
    new CfnOutput(this, 'McpShareUrl', { value: mcpShareFnUrl.url });
    new CfnOutput(this, 'DedupeUrl', { value: dedupeUrl.url });
  }
}
