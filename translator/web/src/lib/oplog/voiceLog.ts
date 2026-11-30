import { logOp } from './log';
import type { VoiceData, VoiceResult } from './types';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Logs one re:Voice command (text only, no audio). Never throws. */
export function logVoice(v: { heard: string; action: string; label: string; result: VoiceResult; reply: string; memoAt?: number }) {
  try {
    const d: VoiceData = { heard: clip(v.heard, 160), action: v.action, actionLabel: v.label, result: v.result, reply: clip(v.reply, 80), ...(v.memoAt ? { memoAt: v.memoAt } : {}) };
    logOp('voice', d);
  } catch { /* ignore */ }
}

/**
 * Real outcome of an executed command, read from its spoken reply. The actions return plain sentences, so the
 * known "nothing was done" replies are matched here. Keep in step with src/voice/actions.ts.
 */
const NOTHING_DONE = /見つかりません|共有していません|共有している同僚はいません|フロア図はまだ登録|フロア図はありません|参加予定のセッションはありません|削除できるメモがありません|はしていません|すでに翻訳しています/;
export const replyOutcome = (reply: string): VoiceResult => (NOTHING_DONE.test(reply) ? 'failed' : 'executed');
