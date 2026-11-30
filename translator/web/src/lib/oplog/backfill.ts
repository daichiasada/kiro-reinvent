import { OPLOG_SCHEMA_VERSION, type OpRecord, type RecoData, type ReportData } from './types';

/**
 * Past activity that existed before the log did. Built at read time (never stored), so it cannot duplicate a
 * live record and disappears when its source is deleted.
 * - AI day plans: the `recoAi` cache keeps the newest 20 (one per input set), each with generatedAt. Older ones are gone.
 * - Reports: the memo report's latest `output` with its updatedAt. That is the last edit, not necessarily the
 *   generation time, so the record is marked approx. Earlier versions of the same report are not kept.
 * - Captions and voice commands were never stored, so they cannot be backfilled.
 */
export interface CachedPlanLike {
  key: string;
  day: string;
  model: string;
  generatedAt: number;
  raw: { picks: unknown[] };
  cands: number;
  latencyMs?: number;
}
export interface ReportLike {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  output?: string;
}

export function backfillReco(plans: CachedPlanLike[], live: OpRecord[]): OpRecord[] {
  const have = new Set(live.filter((r) => r.kind === 'reco').map((r) => (r.data as unknown as RecoData).generatedAt));
  return plans
    .filter((p) => !have.has(p.generatedAt))
    .map((p) => {
      const data: RecoData = { day: p.day, generatedAt: p.generatedAt, interest: '', cands: p.cands, titles: [], ai: true, adopted: p.raw.picks.length, model: p.model, latencyMs: p.latencyMs };
      return { id: `bf:reco:${p.generatedAt}`, kind: 'reco' as const, at: p.generatedAt, updatedAt: p.generatedAt, done: true, v: OPLOG_SCHEMA_VERSION, data: { ...data, key: p.key } };
    });
}

export function backfillReports(reports: ReportLike[], live: OpRecord[], photoCount: (id: string) => number): OpRecord[] {
  const have = new Set(live.filter((r) => r.kind === 'report' && (r.data as unknown as ReportData).op === 'memo').map((r) => (r.data as unknown as ReportData).reportId));
  return reports
    .filter((r) => r.output?.trim() && !have.has(r.id))
    .map((r) => {
      const data: ReportData = { op: 'memo', reportId: r.id, title: r.title, photoCount: photoCount(r.id), chars: r.output!.length };
      return { id: `bf:report:${r.id}`, kind: 'report' as const, at: r.updatedAt, updatedAt: r.updatedAt, done: true, approx: true, v: OPLOG_SCHEMA_VERSION, data: { ...data } };
    });
}
