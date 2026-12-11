#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { ObservabilityStack } from '../lib/observability-stack';

// Separate CDK app for Issue #44. Deploy only this app's stack so the live
// ReInventTranslator / ReInventPicker / ReInventCostAlerts stacks are never
// touched:
//
//   npx cdk deploy --app "npx tsx bin/observability.ts" ReInventObservability \
//     -c pickerFn=... -c askFn=... -c shareSyncFn=... -c shareFn=... \
//     -c alertTopicArn=arn:aws:sns:us-west-2:ACCOUNT:AiCostAlerts
//
// Account-specific Lambda function names and the SNS topic ARN are context
// values on purpose; they are never committed to source.
const app = new App();

const requiredContext = (name: string): string => {
  const value = app.node.tryGetContext(name);
  if (!value) {
    throw new Error(
      `Missing CDK context: ${name}. Pass -c ${name}=... (see the comment at the top of this file).`,
    );
  }
  return value;
};

new ObservabilityStack(app, 'ReInventObservability', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: 'us-west-2',
  },
  pickerFn: requiredContext('pickerFn'),
  askFn: requiredContext('askFn'),
  shareSyncFn: requiredContext('shareSyncFn'),
  shareFn: requiredContext('shareFn'),
  alertTopicArn: requiredContext('alertTopicArn'),
});