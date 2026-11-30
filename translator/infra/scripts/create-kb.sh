#!/usr/bin/env bash
# Creates (idempotently) the Bedrock MANAGED knowledge base + Web Crawler data
# source that backs the 「質問」 tab, then starts one ingestion job.
# Usage: infra/scripts/create-kb.sh [--no-sync]
# Prints KB_ID=... ; pass it to the stack: cdk deploy -c knowledgeBaseId=<id>
set -euo pipefail
REGION=${KB_REGION:-us-west-2}   # not AWS_REGION: the app stack lives in us-west-2
NAME=reinvent-translator-aws-jp
ROLE=ReInventTranslatorKbRole
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
export AWS_DEFAULT_REGION=$REGION AWS_REGION=$REGION

# --- service role (no S3/secrets needed: public site, service-managed embeddings) ---
# Always (re)apply so the role matches $REGION.
aws iam get-role --role-name "$ROLE" >/dev/null 2>&1 || NEW_ROLE=1
TRUST="{
  \"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",
  \"Principal\":{\"Service\":\"bedrock.amazonaws.com\"},\"Action\":\"sts:AssumeRole\",
  \"Condition\":{\"StringEquals\":{\"aws:SourceAccount\":\"$ACCOUNT\"},
  \"ArnLike\":{\"aws:SourceArn\":\"arn:aws:bedrock:$REGION:$ACCOUNT:knowledge-base/*\"}}}]}"
if [ -n "${NEW_ROLE:-}" ]; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document "$TRUST" >/dev/null
else
  aws iam update-assume-role-policy --role-name "$ROLE" --policy-document "$TRUST"
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name models --policy-document "{
  \"Version\":\"2012-10-17\",\"Statement\":[
  {\"Effect\":\"Allow\",\"Action\":[\"bedrock:ListFoundationModels\",\"bedrock:ListCustomModels\"],\"Resource\":\"*\"},
  {\"Effect\":\"Allow\",\"Action\":\"bedrock:InvokeModel\",\"Resource\":\"arn:aws:bedrock:$REGION::foundation-model/amazon.titan-embed-text-v2:0\"}]}"
[ -n "${NEW_ROLE:-}" ] && sleep 15

KB_ID=$(aws bedrock-agent list-knowledge-bases --query "knowledgeBaseSummaries[?name=='$NAME'].knowledgeBaseId | [0]" --output text)
if [ "$KB_ID" = "None" ]; then
  KB_ID=$(aws bedrock-agent create-knowledge-base --name "$NAME" \
    --description "aws.amazon.com/jp scoped crawl for re:Translate" \
    --role-arn "arn:aws:iam::$ACCOUNT:role/$ROLE" \
    --knowledge-base-configuration '{"type":"MANAGED","managedKnowledgeBaseConfiguration":{"embeddingModelType":"MANAGED"}}' \
    --query knowledgeBase.knowledgeBaseId --output text)
fi
echo "KB_ID=$KB_ID"
until [ "$(aws bedrock-agent get-knowledge-base --knowledge-base-id "$KB_ID" --query knowledgeBase.status --output text)" != CREATING ]; do sleep 10; done

DS_ID=$(aws bedrock-agent list-data-sources --knowledge-base-id "$KB_ID" --query "dataSourceSummaries[?name=='aws-jp-web'].dataSourceId | [0]" --output text)
if [ "$DS_ID" = "None" ]; then
  # Scope: 10 seed paths under /jp/, same host + same initial path only (PATH_SPECIFIC),
  # depth 3, 40 links per page, 120 pages/min, robots.txt honored by the service.
  DS_ID=$(aws bedrock-agent create-data-source --knowledge-base-id "$KB_ID" --name aws-jp-web \
    --data-source-configuration file://"$(dirname "$0")/web-datasource.json" \
    --query dataSource.dataSourceId --output text)
fi
echo "DS_ID=$DS_ID"
until [ "$(aws bedrock-agent get-data-source --knowledge-base-id "$KB_ID" --data-source-id "$DS_ID" --query dataSource.status --output text)" != CREATING ]; do sleep 10; done

if [ "${1:-}" != "--no-sync" ]; then
  aws bedrock-agent start-ingestion-job --knowledge-base-id "$KB_ID" --data-source-id "$DS_ID" \
    --query ingestionJob.ingestionJobId --output text
fi
