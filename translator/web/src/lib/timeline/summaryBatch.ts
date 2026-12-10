// Issue #38 item 5a: which timeline items have no summary yet, how many one tap may make, and the sequential runner.
// Pure (no network, no IndexedDB, no React) so web/scripts/summarybatch-check.mjs can run it in Node.
// A conversation's summary is its AI title (Issue #20); a captions run's is CaptionText.summary.overview (Issue #30).
import type { TimelineItem } from './types';

/** Most conversations / captions runs one tap makes (cost and time stay small; tap again for more). */
export const CONV_CAP = 20;
export const CAPS_CAP = 10;
/** Runs shorter than this are not counted (too little to summarize). */
export const MIN_CAPS_LINES = 5;
/** Upper bounds per call, from the same assumptions as Issues #20 and #30 (Haiku 4.5 title <= 1,500 in / 100 out; Nova 2 Lite summary <= 6,000 in / 900 out). */
export const USD_PER_CONV = 0.002;
export const USD_PER_CAPS = 0.003;
export const YEN_PER_USD = 155;

export interface Target { kind: 'conv' | 'caps'; id: string; at: number }
export interface ConvLike { id: string; title?: string; items: { original: string }[] }

/** Conversations without any title (a user title or an AI title counts as one) that have something to summarize. */
export function missingConvs(items: TimelineItem[], convs: Map<string, ConvLike>): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (it.kind !== 'conv' || it.hidden) continue;
    const id = it.refs.find((r) => r.type === 'conv')?.id;
    const c = id ? convs.get(id) : undefined;
    if (!id || !c || seen.has(id) || c.title?.trim() || !c.items.some((u) => u.original.trim().length > 3)) continue;
    seen.add(id);
    out.push({ kind: 'conv', id, at: it.start });
  }
  return out;
}

/** Finished captions runs with saved text (5 lines or more) and no saved summary. Nothing when saving caption text is off. */
export function missingCaps(items: TimelineItem[], summaries: Map<string, string>, captionTextOn: boolean): Target[] {
  if (!captionTextOn) return [];
  const out: Target[] = [];
  for (const it of items) {
    const op = it.kind === 'captions' ? it.ops?.[0] : undefined;
    if (!op || it.hidden || !op.done || summaries.get(it.id)) continue;
    const lines = typeof op.data.lines === 'number' ? op.data.lines : 0;
    if (lines < MIN_CAPS_LINES || op.data.textSaved === false) continue;
    out.push({ kind: 'caps', id: op.id, at: op.at });
  }
  return out;
}

export interface Plan { convs: Target[]; caps: Target[]; convTotal: number; capsTotal: number; usd: number; yen: number }

/** What one tap would do: newest first, up to the caps. `convTotal`/`capsTotal` are the counts before the caps. */
export function planBatch(convs: Target[], caps: Target[]): Plan {
  const newest = (a: Target, b: Target) => b.at - a.at;
  const c = convs.toSorted(newest).slice(0, CONV_CAP);
  const k = caps.toSorted(newest).slice(0, CAPS_CAP);
  const usd = c.length * USD_PER_CONV + k.length * USD_PER_CAPS;
  return { convs: c, caps: k, convTotal: convs.length, capsTotal: caps.length, usd, yen: Math.ceil(usd * YEN_PER_USD) };
}

export type WorkResult = { status: 'made' } | { status: 'skipped'; reason: string };
export interface BatchResult { made: number; skipped: number; failed: number; reasons: Record<string, number>; cancelled: boolean; done: number; total: number }

/**
 * Runs one at a time, in order. `work` must never overwrite an existing title or summary. A throw counts as failed (its reason is
 * `reasonOf(err)`) and the run goes on. After `signal` aborts, no new call starts; `work` receives the signal to cancel the call in flight.
 */
export async function runBatch(
  targets: Target[],
  work: (t: Target, signal: AbortSignal) => Promise<WorkResult>,
  o: { signal: AbortSignal; reasonOf: (err: unknown) => string; onProgress?: (r: BatchResult) => void },
): Promise<BatchResult> {
  const r: BatchResult = { made: 0, skipped: 0, failed: 0, reasons: {}, cancelled: false, done: 0, total: targets.length };
  const note = (reason: string) => { r.reasons[reason] = (r.reasons[reason] ?? 0) + 1; };
  for (const t of targets) {
    if (o.signal.aborted) break;
    try {
      const w = await work(t, o.signal);
      if (o.signal.aborted && w.status === 'made') { r.made++; r.done++; break; }
      if (w.status === 'made') r.made++;
      else { r.skipped++; note(w.reason); }
    } catch (err) {
      if (o.signal.aborted) break;
      r.failed++;
      note(o.reasonOf(err));
    }
    r.done++;
    o.onProgress?.({ ...r });
  }
  r.cancelled = o.signal.aborted;
  return r;
}

/** One line for the end of a batch: 「作成 N 件、スキップ M 件、失敗 K 件 (理由 ×件)」. */
export function resultLine(r: BatchResult): string {
  const why = Object.entries(r.reasons).map(([k, n]) => `${k} ${n} 件`).join('、');
  return `${r.cancelled ? '中止しました。' : ''}作成 ${r.made} 件、スキップ ${r.skipped} 件、失敗 ${r.failed} 件${why ? ` (${why})` : ''}`;
}
