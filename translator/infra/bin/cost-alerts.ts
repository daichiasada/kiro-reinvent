#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { CostAlertsStack } from '../lib/cost-alerts-stack';

// Separate CDK app for Issue #43. Deploy only this app's stack so the live
// ReInventTranslator / ReInventPicker web stacks are never touched:
//
//   npx cdk deploy --app "npx tsx bin/cost-alerts.ts" ReInventCostAlerts \
//     -c budgetEmail=you@example.com
//
// The account/region come from the normal CDK environment (CDK_DEFAULT_*),
// i.e. the credentials/region configured for the AWS CLI at deploy time.
const app = new App();

new CostAlertsStack(app, 'ReInventCostAlerts', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  budgetEmail: app.node.tryGetContext('budgetEmail'),
});