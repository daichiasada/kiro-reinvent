/**
 * Metadata derived from the session code (e.g. "COP344-S-SC2", "IND3360").
 * Adapted from re:Translate recoMeta.ts. Every code prefix in src/data/events.json is
 * listed in TRACKS (asserted by scripts/core-check.mjs). Events without a code fall into "other".
 */
export interface TrackInfo {
  id: string;
  ja: string;
  en: string;
}

export const TRACKS: Record<string, TrackInfo> = {
  AIM: { id: 'AIM', ja: 'AI/ML・生成AI', en: 'AI/ML and generative AI' },
  SEC: { id: 'SEC', ja: 'セキュリティ', en: 'Security' },
  DAT: { id: 'DAT', ja: 'データベース', en: 'Databases' },
  ANT: { id: 'ANT', ja: 'アナリティクス', en: 'Analytics' },
  COP: { id: 'COP', ja: 'コスト最適化・運用', en: 'Cloud operations and cost optimization' },
  COM: { id: 'COM', ja: 'コミュニティ', en: 'Community' },
  SVS: { id: 'SVS', ja: 'サーバーレス', en: 'Serverless' },
  CMP: { id: 'CMP', ja: 'コンピューティング', en: 'Compute' },
  STG: { id: 'STG', ja: 'ストレージ', en: 'Storage' },
  NET: { id: 'NET', ja: 'ネットワーク', en: 'Networking' },
  CON: { id: 'CON', ja: 'コンテナ', en: 'Containers' },
  MAM: { id: 'MAM', ja: 'マイグレーション・モダナイゼーション', en: 'Migration and modernization' },
  DVT: { id: 'DVT', ja: 'デベロッパー・開発ツール', en: 'Developer tools' },
  ARC: { id: 'ARC', ja: 'アーキテクチャ', en: 'Architecture' },
  IND: { id: 'IND', ja: '業界・お客様事例', en: 'Industry and customer stories' },
  BIZ: { id: 'BIZ', ja: 'ビジネスアプリケーション', en: 'Business applications' },
  ACT: { id: 'ACT', ja: 'アクティビティ', en: 'Activities' },
  TNC: { id: 'TNC', ja: '技術トレーニング・認定', en: 'Training and certification' },
  MUP: { id: 'MUP', ja: 'マルチパートナー', en: 'Partner and multi-vendor' },
  INV: { id: 'INV', ja: 'イノベーション', en: 'Innovation' },
  PEX: { id: 'PEX', ja: 'パートナー向け', en: 'Partner experience' },
  SUP: { id: 'SUP', ja: 'スタートアップ', en: 'Startups' },
  HMC: { id: 'HMC', ja: 'ハイブリッド・エッジ', en: 'Hybrid and edge' },
  OPN: { id: 'OPN', ja: 'オープンソース', en: 'Open source' },
  API: { id: 'API', ja: 'アプリ統合・API', en: 'Application integration and APIs' },
  GHJ: { id: 'GHJ', ja: 'ゲーム・ハンズオン競技', en: 'Games and hands-on competitions' },
  AWS: { id: 'AWS', ja: 'AWS全般・特別セッション', en: 'AWS featured sessions' },
  AMZ: { id: 'AMZ', ja: 'Amazon社内事例', en: 'Amazon builders' },
  SNR: { id: 'SNR', ja: 'シニアリーダー向け', en: 'Senior leaders' },
  WOC: { id: 'WOC', ja: 'Women of the Cloud', en: 'Women of the Cloud' },
  KEY: { id: 'KEY', ja: 'キーノート', en: 'Keynotes' },
  JPN: { id: 'JPN', ja: '日本向け', en: 'Japan' },
};

export const OTHER_TRACK: TrackInfo = { id: 'OTHER', ja: 'その他', en: 'Other' };

export interface RecoMeta {
  track: TrackInfo;
  /** 100 to 500, or 0 when unknown. */
  level: number;
  sponsored: boolean;
  /** Repeat (-R, -R1...) or extra schedule slot (-SC2...) of a session. */
  isRepeat: boolean;
  /** Code of the original session, e.g. "COP344" for "COP344-S-SC2". */
  repeatOf?: string;
}

const CODE_RE = /^([A-Z]+)(\d+)((?:-[A-Z0-9]+)*)$/;

export function recoMeta(code?: string): RecoMeta {
  const m = code ? CODE_RE.exec(code) : null;
  if (!m) return { track: OTHER_TRACK, level: 0, sponsored: false, isRepeat: false };
  const [, prefix, num, suffix] = m;
  const parts = suffix.split('-').filter(Boolean);
  const isRepeat = parts.some((p) => /^R\d*$/.test(p) || /^SC\d+$/.test(p));
  const first = Number(num[0]);
  return {
    track: TRACKS[prefix] ?? OTHER_TRACK,
    level: first >= 1 && first <= 5 ? first * 100 : 0,
    sponsored: parts.includes('S'),
    isRepeat,
    repeatOf: isRepeat ? prefix + num : undefined,
  };
}

/**
 * JA/EN synonym groups for interest terms. A query or title that contains any
 * term of a group matches the whole group. Terms are matched lowercase.
 */
export const KEYWORD_GROUPS: { key: string; terms: string[] }[] = [
  { key: 'agent', terms: ['エージェント', 'agent', 'agentic', 'agentcore', 'mcp', 'strands', 'kiro'] },
  { key: 'genai', terms: ['生成ai', '生成 ai', 'genai', 'generative', 'bedrock', 'llm', 'rag', 'foundation model', '基盤モデル', 'nova'] },
  { key: 'ml', terms: ['機械学習', 'sagemaker', 'machine learning', 'ml ', 'training', 'inference', '推論'] },
  { key: 'security', terms: ['セキュリティ', 'security', 'iam', 'guardduty', 'zero trust', 'ゼロトラスト', 'compliance', 'コンプライアンス', 'appsec'] },
  { key: 'container', terms: ['コンテナ', 'container', 'eks', 'ecs', 'kubernetes', 'k8s', 'fargate'] },
  { key: 'serverless', terms: ['サーバーレス', 'serverless', 'lambda', 'step functions', 'eventbridge'] },
  { key: 'data', terms: ['データ', 'data', 'analytics', 'アナリティクス', 'athena', 'redshift', 'glue', 'iceberg', 'lakehouse', 'データベース', 'database', 'aurora', 'dynamodb'] },
  { key: 'cost', terms: ['コスト', 'cost', 'finops', '最適化', 'optimization', 'graviton', 'spot'] },
  { key: 'migration', terms: ['移行', 'マイグレーション', 'migration', 'modernization', 'モダナイゼーション', 'mainframe', 'vmware'] },
  { key: 'network', terms: ['ネットワーク', 'network', 'vpc', 'cloudfront', 'connectivity'] },
  { key: 'storage', terms: ['ストレージ', 'storage', 's3', 'efs', 'fsx'] },
  { key: 'devtools', terms: ['開発者', 'developer', 'devops', 'ci/cd', 'cdk', 'terraform', 'iac', 'コーディング', 'coding'] },
  { key: 'ops', terms: ['運用', 'observability', 'オブザーバビリティ', 'monitoring', '監視', 'cloudwatch', 'sre', 'resilience', 'レジリエンス'] },
  { key: 'iot', terms: ['iot', 'edge', 'エッジ', 'robot', 'ロボット', 'physical ai', 'manufacturing', '製造'] },
];

/** Keyword groups present in a text. */
export function keywordKeys(text: string): string[] {
  const t = text.toLowerCase();
  return KEYWORD_GROUPS.filter((g) => g.terms.some((w) => t.includes(w))).map((g) => g.key);
}

/** Level digit used for the SAA audience: 200-300 is the center. */
export const LEVEL_LABEL: Record<number, string> = {
  100: 'L100 入門',
  200: 'L200 基礎',
  300: 'L300 中級',
  400: 'L400 上級',
  500: 'L500 エキスパート',
};
