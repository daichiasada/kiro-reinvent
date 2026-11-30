import { logOp } from './log';
import { MAX_DRAFT_CHARS, type ReportData } from './types';

/** Logs a report action: memo report generated, timeline AI draft made, or timeline exported. Never throws. */
export function logReport(d: ReportData) {
  try {
    logOp('report', { ...d, ...(d.body ? { body: d.body.slice(0, MAX_DRAFT_CHARS) } : {}) });
  } catch { /* ignore */ }
}

/** First and last day of a list of 'YYYY-MM-DD' keys. */
export function periodOf(days: string[]): ReportData['period'] {
  const s = [...days].sort();
  return s.length ? { from: s[0], to: s[s.length - 1] } : undefined;
}
