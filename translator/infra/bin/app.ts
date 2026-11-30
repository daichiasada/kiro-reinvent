#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { TranslatorStack } from '../lib/translator-stack';

const app = new App();

// us-west-2 (Oregon) is the closest Region to Las Vegas that offers every
// service the app needs, including Amazon Nova 2 Lite via the US inference profile.
new TranslatorStack(app, 'ReInventTranslator', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: app.node.tryGetContext('region') ?? 'us-west-2',
  },
  modelId: app.node.tryGetContext('modelId') ?? 'us.amazon.nova-2-lite-v1:0',
  // Created by infra/scripts/create-kb.sh; the ID is kept in cdk.json context.
  knowledgeBaseId: app.node.tryGetContext('knowledgeBaseId'),
  knowledgeBaseCrawledAt: app.node.tryGetContext('knowledgeBaseCrawledAt') ?? '',
  // Writes the cited 質問 answers; chosen by measurement (ASK_ARCHITECTURE.md).
  askAnswerModelId: app.node.tryGetContext('askAnswerModelId') ?? 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  // re:Voice intent (browser): Converse tool use, measured in VOICE_DESIGN.md (意図解釈).
  voiceModelId: app.node.tryGetContext('voiceModelId') ?? 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
});
