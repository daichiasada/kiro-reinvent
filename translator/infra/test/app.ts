#!/usr/bin/env node
// Throwaway: `cd infra && npx cdk deploy --app "npx tsx test/app.ts" ShareTest --require-approval never`
// Destroy when done: `npx cdk destroy --app "npx tsx test/app.ts" ShareTest -f`
import { App } from 'aws-cdk-lib';
import { ShareTestStack } from './share-test-stack';

const app = new App();
new ShareTestStack(app, 'ShareTest', { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-west-2' } });
