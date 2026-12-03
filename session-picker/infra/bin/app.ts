import { App } from 'aws-cdk-lib';
import { PickerStack } from '../lib/picker-stack';

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;

new PickerStack(app, 'ReInventPicker', {
  env: { region: 'us-west-2', account: process.env.CDK_DEFAULT_ACCOUNT },
  // Chosen in PICKER_DESIGN.md (model comparison, Ergo benchmark 2026-12-03). Override: -c modelId=us.anthropic.claude-haiku-4-5-20251001-v1:0
  // or -c modelId=us.amazon.ergo-1.0 -c chatModelId=us.amazon.ergo-1.0 (see README: Ergo needs a longer timeout and costs about 14x per call).
  modelId: ctx('modelId') ?? 'us.amazon.nova-2-lite-v1:0',
  chatModelId: ctx('chatModelId'),
  dailyCap: Number(ctx('dailyCap') ?? 1500),
  ipLimit10m: Number(ctx('ipLimit10m') ?? 10),
  ipLimitDay: Number(ctx('ipLimitDay') ?? 60),
  // ERGO mode (opt-in per request). 150 calls/day: worst case ~US$9.3 (about 1,400 yen), see PICKER_DESIGN.md.
  ergoModelId: ctx('ergoModelId') ?? 'us.amazon.ergo-1.0',
  ergoChatModelId: ctx('ergoChatModelId'),
  ergoDailyCap: Number(ctx('ergoDailyCap') ?? 150),
  ipLimitErgoDay: Number(ctx('ipLimitErgoDay') ?? 5),
  ipLimitErgo10m: Number(ctx('ipLimitErgo10m') ?? 2),
  ergoMaxConcurrent: Number(ctx('ergoMaxConcurrent') ?? 2),
  reservedConcurrency: Number(ctx('reservedConcurrency') ?? 5),
  budgetUsd: Number(ctx('budgetUsd') ?? 100),
  // Unset by default. Without it the budget alerts go only to the SNS topic (see README).
  budgetEmail: ctx('budgetEmail'),
});
