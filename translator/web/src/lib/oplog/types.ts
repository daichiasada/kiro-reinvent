/**
 * Operation log: what the user did with the app (captions, translate mode, voice commands, AI day plans,
 * reports). Stored on this device only, in its own IndexedDB `retranslate-oplog` (see TIMELINE_DESIGN.md).
 * All times are UTC epoch ms.
 */
export const OPLOG_SCHEMA_VERSION = 1;

export type OpKind = 'captions' | 'translate' | 'voice' | 'reco' | 'report' | 'announce';
export const OP_KINDS: readonly OpKind[] = ['captions', 'translate', 'voice', 'reco', 'report', 'announce'];

export interface OpRecord {
  id: string;
  kind: OpKind;
  /** Start (or the moment, for one-shot records). */
  at: number;
  /** End of a session record. Missing while it is still running or when it is a moment. */
  end?: number;
  /** Last write, used as the end of a session that was never closed (tab killed). */
  updatedAt: number;
  done: boolean;
  /** The session was closed by recovery at its last save, not by the user. */
  recovered?: boolean;
  /** Time is a best guess (made from older data, see backfill.ts). */
  approx?: boolean;
  v: number;
  data: Record<string, unknown>;
}

export interface CaptionsData {
  lines: number;
  ar: boolean;
  /** Caption text was saved (the switch was on). The text itself lives in the `texts` store. */
  textSaved: boolean;
  stability?: string;
  /** Memo photo entry ids taken during this session (see lib/captionPhoto.ts). */
  photoIds?: string[];
}
/** One announcement caught by the standby mode (字幕 tab). The text itself lives in the `texts` store, like captions. */
export interface AnnounceData {
  /** Final English lines heard in this detection. */
  lines: number;
  /** Seconds from detection to the end of the session. */
  durationSec: number;
  /** Audio seconds sent to Transcribe (pre-roll included): what the hour cap counts. */
  audioSec: number;
  /** Japanese was spoken into the earphones. */
  spoken: boolean;
  textSaved: boolean;
  /** silence: the announcement ended. max: cut at the longest session. cap: hourly cap reached. stop: standby switched off. error. */
  reason: string;
  sensitivity: string;
}
export interface TranslateData {
  speed: 'fast' | 'balanced' | 'accurate';
  earphone: boolean;
  /** Lines of the other person that were translated. */
  heard: number;
  /** The user's own Japanese replies (English + katakana). */
  replies: number;
  convIds: string[];
  /** Why it ended: stop button, idle, error. */
  reason?: string;
}
export type VoiceResult = 'executed' | 'asked' | 'cancelled' | 'failed';
export interface VoiceData {
  heard: string;
  /** VoiceAction kind, or 'unknown'. */
  action: string;
  actionLabel: string;
  result: VoiceResult;
  /** Short spoken reply (<= 80 chars). */
  reply: string;
  /** When a memo was saved by this command: its time, to link the memo item. */
  memoAt?: number;
}
export interface RecoData {
  day: string;
  generatedAt: number;
  interest: string;
  cands: number;
  titles: string[];
  /** false: the AI call failed and the on-device rules were shown. */
  ai: boolean;
  adopted: number;
  model?: string;
  latencyMs?: number;
  error?: string;
  /** Issue #28: made from a captions run (interest = the topics, titles = the sessions shown, adopted = how many were shown). */
  src?: 'captions';
  captionsAt?: number;
  keynote?: string;
}
export interface ReportData {
  /** memo: メモ画面の報告書. draft: タイムラインの AI 下書き. export: 書き出し. */
  op: 'memo' | 'draft' | 'export';
  reportId?: string;
  title: string;
  template?: string;
  model?: string;
  formats?: string[];
  photoCount: number;
  period?: { from: string; to: string };
  chars?: number;
  /** Draft body, capped (draft only). */
  body?: string;
}

export interface CaptionLine { at: number; en: string; ja: string }
/** Issue #30: 字幕の要約. Optional field of the caption text row (so it is deleted, pruned and backed up with it; old readers ignore it). */
export interface CaptionSummary {
  overview: string;
  points: string[];
  /** Announced products / features. */
  notes: string[];
  createdAt: number;
  model: string;
  /** Made from selected lines only (a long talk). */
  sampled: boolean;
}
export interface CaptionText { id: string; at: number; lines: CaptionLine[]; bytes: number; summary?: CaptionSummary }

export const MAX_OPS = 5000;
export const MAX_TEXT_BYTES = 2_000_000;
export const MAX_TEXT_BYTES_PER_SESSION = 300_000;
export const MAX_DRAFT_CHARS = 6000;
/** A running session saves its progress this often; one that stopped saving this long ago is closed by recovery. */
export const HEARTBEAT_MS = 30_000;
export const STALE_MS = 3 * HEARTBEAT_MS;
