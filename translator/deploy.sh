#!/usr/bin/env bash
# Builds the PWA, deploys the stack, and (optionally) creates your login user.
# usage: ./deploy.sh [your-email@example.com]
set -euo pipefail
cd "$(dirname "$0")"
REGION="${REGION:-us-west-2}"

(cd web && npm ci && npm run build)
(cd infra && npm ci && npx cdk bootstrap "aws://$(aws sts get-caller-identity --query Account --output text)/$REGION" \
  && npx cdk deploy --require-approval never -c region="$REGION" --outputs-file ../outputs.json)

POOL_ID=$(node -p "require('./outputs.json').ReInventTranslator.UserPoolId")
URL=$(node -p "require('./outputs.json').ReInventTranslator.AppUrl")

if [[ -n "${1:-}" ]]; then
  # Cognito emails a temporary password; you set a new one on first sign-in.
  aws cognito-idp admin-create-user --region "$REGION" --user-pool-id "$POOL_ID" \
    --username "$1" --user-attributes Name=email,Value="$1" Name=email_verified,Value=true \
    --desired-delivery-mediums EMAIL >/dev/null
  echo "User $1 created. Check your inbox for the temporary password."
fi

echo "App: $URL"
