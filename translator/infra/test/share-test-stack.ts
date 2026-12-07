// Throwaway stack to verify the 共有リンク (Issue #4) Lambda/DynamoDB/S3 wiring in isolation, BEFORE touching the
// production ReInventTranslator stack. Deploy under its own stack name, test, then destroy. Not part of bin/app.ts
// and never referenced by the real stack; delete this directory once the feature has shipped if it is in the way.
import {
  CfnOutput, Duration, RemovalPolicy, Stack, type StackProps,
  aws_dynamodb as dynamodb, aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_s3 as s3,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as path from 'node:path';

export class ShareTestStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const shareTable = new dynamodb.TableV2(this, 'ShareTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      globalSecondaryIndexes: [{ indexName: 'byShareId', partitionKey: { name: 'byShareId', type: dynamodb.AttributeType.STRING } }],
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const shareBucket = new s3.Bucket(this, 'ShareBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const shareFn = new nodejs.NodejsFunction(this, 'ShareFn', {
      entry: path.join(__dirname, '../lambda/share/index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'ShareFnLogs', { retention: logs.RetentionDays.ONE_DAY, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { SHARE_TABLE: shareTable.tableName, SHARE_BUCKET: shareBucket.bucketName },
      bundling: { externalModules: [], minify: true, target: 'node24', sourceMap: false },
    });
    shareFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:Query'], resources: [`${shareTable.tableArn}/index/byShareId`] }));
    shareFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:UpdateItem'], resources: [shareTable.tableArn] }));
    shareFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [shareBucket.arnForObjects('share/*')] }));
    // AWS_IAM here too, but exposed to this account's own callers (no CloudFront/OAC in the throwaway test):
    // the test script below signs its request with the deploying credentials, which is fine for a one-off
    // functional check of the Lambda's own logic and mirrors what CloudFront's OAC would present in production.
    const shareFnUrl = shareFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });
    shareFnUrl.grantInvokeUrl(new iam.AccountRootPrincipal());

    new CfnOutput(this, 'ShareTableName', { value: shareTable.tableName });
    new CfnOutput(this, 'ShareBucketName', { value: shareBucket.bucketName });
    new CfnOutput(this, 'ShareFnUrl', { value: shareFnUrl.url });
    new CfnOutput(this, 'ShareFnName', { value: shareFn.functionName });
  }
}
