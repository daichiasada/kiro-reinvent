// Issue #38 item 5a: makes one summary and stores it. Conversation: the AI title (Issue #20, never replaces an existing title).
// Captions run: the Issue #30 summary on the caption text row (never replaces an existing one; only when saving caption text is on).
import { generateTitle } from '../convTitle';
import { getConvSession, setAutoTitle } from '../history';
import { MIN_CHARS, captionExcerpt } from '../nextSessions';
import { getCaptionText, saveCaptionSummary } from '../oplog/log';
import { captionTextEnabled } from '../oplog/settings';
import { readSummary } from '../captionSummary';
import type { Target, WorkResult } from './summaryBatch';

/** One Bedrock call at most. Throws on network or model errors (the caller shows the reason); nothing is stored then. */
export async function makeSummary(t: Target, signal?: AbortSignal): Promise<WorkResult> {
  return t.kind === 'conv' ? makeConv(t.id, signal) : makeCaps(t.id, t.at, signal);
}

async function makeConv(id: string, signal?: AbortSignal): Promise<WorkResult> {
  const s = await getConvSession(id);
  if (!s) return { status: 'skipped', reason: '会話が見つかりません' };
  if (s.title) return { status: 'skipped', reason: 'すでにタイトルがあります' };
  const title = await generateTitle(s.items, signal);
  if (!title) throw new Error('empty');
  await setAutoTitle(id, title); // writes only while there is still no title
  const after = await getConvSession(id);
  return after?.title === title ? { status: 'made' } : { status: 'skipped', reason: 'すでにタイトルがあります' };
}

async function makeCaps(id: string, at: number, signal?: AbortSignal): Promise<WorkResult> {
  if (!captionTextEnabled()) return { status: 'skipped', reason: '字幕の本文を保存しない設定のため' };
  const t = await getCaptionText(id);
  if (readSummary(t?.summary)) return { status: 'skipped', reason: 'すでに要約があります' };
  const ex = captionExcerpt(t?.lines ?? []);
  if (ex.chars < MIN_CHARS) return { status: 'skipped', reason: '字幕の英語が短いため' };
  const ai = await import('../captionSummaryAi');
  const sum = await ai.askSummary(ex, signal);
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  // Re-check right before saving: a summary made meanwhile (another tap, another tab) is never replaced.
  if (readSummary((await getCaptionText(id))?.summary)) return { status: 'skipped', reason: 'すでに要約があります' };
  return (await saveCaptionSummary(id, at, sum)) ? { status: 'made' } : { status: 'skipped', reason: '保存されませんでした' };
}
