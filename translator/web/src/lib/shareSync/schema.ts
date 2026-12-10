import type { SessionSummary, TimelineKind, TimelineStatus } from '../timeline/types';

/**
 * 同期するReadOnly共有の「共有用データ(投影)」。REFERENCE_MODE.md / SHARE_SYNC_DESIGN.md を参照。
 * 1 回のクラウド同期で 1 つの syncId を作り、manifest と日別ファイルをまとめて切り替える。
 * 所有者の ID、メールアドレス、座標、操作ログの生データ、写真の元データ、ハッシュ以外の内部フィールドは入れない。
 */
export const SHARE_SYNC_SCHEMA = 'retranslate-share-sync';
export const SHARE_SYNC_VERSION = 1;

/** 1 つの日別ファイルの上限 (文字数)。超えたら字幕の全文、会話の本文の順に削り、truncated を立てる。 */
export const MAX_DAY_CHARS = 1_500_000;
/** 1 回の同期に含める日数の上限。 */
export const MAX_SYNC_DAYS = 120;
/** 1 回の同期に含める項目数の上限。 */
export const MAX_SYNC_ITEMS = 20_000;

export interface ProjItem {
  id: string;
  kind: TimelineKind;
  start: number;
  end: number;
  placeName?: string;
  status: TimelineStatus;
  title: string;
  text?: string;
  sessionId?: string;
  session?: SessionSummary;
  attachments: string[];
  evidence: string[];
  edited?: boolean;
  cover?: boolean;
  linked?: { session: SessionSummary; guess: boolean };
  links?: string[];
  /** 内容ハッシュ。`photos/<hash>.jpg` を指す。 */
  photo?: string;
}

export interface ProjSummary { overview: string; points: string[]; notes: string[] }
export interface ProjConvLine { at: number; lang: string; original: string; translated: string }
export interface ProjConv { id: string; startedAt: number; endedAt: number; title?: string; items: ProjConvLine[] }
export interface ProjCaptionLine { at: number; en: string; ja: string }

export interface ProjDay {
  schema: typeof SHARE_SYNC_SCHEMA;
  v: typeof SHARE_SYNC_VERSION;
  syncId: string;
  date: string;
  items: ProjItem[];
  /** 項目 id -> 字幕の要約 */
  summaries: Record<string, ProjSummary>;
  /** 項目 id (`conv:<id>`) -> 会話 */
  conversations: Record<string, ProjConv>;
  /** 項目 id (`op:<id>`) -> 字幕の全文 */
  captionText: Record<string, ProjCaptionLine[]>;
  truncated?: boolean;
}

export interface ProjManifestDay { date: string; file: string; items: number; chars: number; truncated?: boolean }

export interface ProjManifest {
  schema: typeof SHARE_SYNC_SCHEMA;
  v: typeof SHARE_SYNC_VERSION;
  syncId: string;
  /** ISO 8601 */
  syncedAt: string;
  period: { from: string; to: string } | null;
  counts: { days: number; items: number; photos: number };
  days: ProjManifestDay[];
  /** この同期で配信してよい写真の内容ハッシュ (閲覧用 URL の発行はこの一覧にあるものだけ)。 */
  photos: string[];
  limits: { maxDayChars: number; maxDays: number; maxItems: number };
  /** 上限を超えて落とした日数・項目数。0 でなければ画面に明示する。 */
  dropped: { days: number; items: number };
}

export interface Projection {
  manifest: ProjManifest;
  days: Record<string, ProjDay>;
}

export const dayFilePath = (date: string) => `days/${date}.json`;
export const photoPath = (hash: string) => `photos/${hash}.jpg`;
