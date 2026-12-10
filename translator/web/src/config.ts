export interface AppConfig {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  identityPoolId: string;
  modelId: string;
  /** Titan text embeddings model used to embed the recommendation interests. */
  embedModelId?: string;
  locationTable: string;
  floorMapBucket: string;
  /** Private bucket for the opt-in cloud backup (one prefix per Cognito identity). */
  backupBucket?: string;
  /** 共有リンク (Issue #4): private bucket for published read-only timeline snapshots. */
  shareBucket?: string;
  /** 共有リンク: table of published shares (pk identity id, sk shareId), with a byShareId GSI for the public read Lambda. */
  shareTable?: string;
  /** 同期するReadOnly共有: private bucket of published projections (sync/<identityId>/...). Absent until deployed. */
  shareSyncBucket?: string;
  /** 同期するReadOnly共有: table of shares, AI tokens and the projection pointer (pk identity id). */
  shareSyncTable?: string;
  /** Function URL of the read-only MCP over the share projection (bearer = AI token `rts_...`). */
  mcpShareUrl?: string;
  /** AIツール(MCP)用のトークン表 (pk identity id, sk tokenId). Absent until the MCP stack is deployed. */
  mcpTable?: string;
  /** Function URL of the read-only MCP server (backups only). */
  mcpUrl?: string;
  /** Function URL of the duplicate photo finder (AuthType AWS_IAM, plus x-id-token). */
  dedupeUrl?: string;
  mapStyleUrl: string;
  knowledgeBaseId: string;
  /** YYYY-MM-DD the aws.amazon.com/jp pages were last crawled (shown in the 質問 tab). */
  knowledgeBaseCrawledAt: string;
  /** Function URL of the ask Lambda (AuthType AWS_IAM, NDJSON stream) used by the 質問 tab. */
  askUrl?: string;
  /** Bedrock model (Claude Haiku 4.5 US inference profile) that turns a re:Voice utterance into an action. */
  voiceModelId?: string;
  /** Bedrock model (Nova Micro US inference profile) for simultaneous-interpretation translation. */
  simModelId?: string;
  /** Bedrock model (Claude Haiku 4.5 US inference profile) for finished conversation utterances. */
  convModelId?: string;
}

let config: AppConfig | undefined;

/** Loads /config.json, which the CDK stack writes at deploy time. */
export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch('/config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`config.json を読み込めません (${res.status})`);
  config = (await res.json()) as AppConfig;
  return config;
}

export function getConfig(): AppConfig {
  if (!config) throw new Error('config not loaded');
  return config;
}
