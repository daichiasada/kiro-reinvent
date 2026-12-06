import { deleteAllOps as deleteAllOpsDb, deleteAllTexts, deleteOpIds, getText, listOpRecords, prune, putOp, putSummary, putText } from './db';
import { closeUnfinished } from './group';
import { captionTextEnabled, oplogEnabled } from './settings';
import { MAX_TEXT_BYTES_PER_SESSION, OPLOG_SCHEMA_VERSION, type CaptionLine, type CaptionSummary, type CaptionText, type OpKind, type OpRecord } from './types';

/**
 * Recording API. Every function here is fire and forget: it returns at once, never throws and never rejects,
 * so a missing or broken IndexedDB cannot change what the original operation does.
 */
const live = new Map<string, OpRecord>();
/** Ids of sessions deleted or switched off while running: they must never be written again (record or text). */
const dropped = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
let writes = 0;

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Runs `fn` after earlier writes, swallowing every failure. */
function enqueue(fn: () => Promise<unknown>) {
  chain = chain.then(fn).catch(() => undefined);
}

/** Runs a delete after the queued writes so an earlier save cannot bring the data back. */
function ordered<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn);
  chain = p.catch(() => undefined);
  return p;
}

function save(r: OpRecord) {
  const copy = { ...r, data: { ...r.data } };
  enqueue(async () => {
    await putOp(copy);
    if (++writes % 20 === 0) await prune();
  });
}

/** One moment (a voice command, a generated plan, a report). Returns its id. */
export function logOp(kind: OpKind, data: object, opts: { at?: number; id?: string } = {}): string {
  const id = opts.id ?? newId();
  try {
    if (!oplogEnabled()) return id;
    const at = opts.at ?? Date.now();
    save({ id, kind, at, updatedAt: at, done: true, v: OPLOG_SCHEMA_VERSION, data: { ...data } });
  } catch { /* logging never breaks the caller */ }
  return id;
}

/** Starts a session record (captions, translate mode). Returns its id; pass it to updateOp / finishOp. */
export function startOp(kind: OpKind, data: object, at = Date.now()): string {
  const id = newId();
  try {
    if (!oplogEnabled()) return id;
    const r: OpRecord = { id, kind, at, updatedAt: at, done: false, v: OPLOG_SCHEMA_VERSION, data: { ...data } };
    live.set(id, r);
    save(r);
  } catch { /* ignore */ }
  return id;
}

/** Periodic save of a running session. */
export function updateOp(id: string, data: object, now = Date.now()) {
  try {
    const r = live.get(id);
    if (!r) return;
    if (!oplogEnabled()) { live.delete(id); dropped.add(id); return; }
    r.data = { ...r.data, ...data };
    r.updatedAt = now;
    save(r);
  } catch { /* ignore */ }
}

export function finishOp(id: string, data: object = {}, now = Date.now()) {
  try {
    const r = live.get(id);
    if (!r) return;
    live.delete(id);
    if (!oplogEnabled()) { dropped.add(id); return; }
    r.data = { ...r.data, ...data };
    r.updatedAt = now;
    r.end = Math.max(now, r.at);
    r.done = true;
    save(r);
  } catch { /* ignore */ }
}

/** Saves caption text of a session when the caption-text switch is on. Newest lines win when over the cap. */
export function saveCaptionText(id: string, lines: CaptionLine[], at: number) {
  try {
    if (!oplogEnabled() || !captionTextEnabled() || !lines.length || dropped.has(id)) return;
    let bytes = 0;
    const kept: CaptionLine[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const b = lines[i].en.length * 2 + lines[i].ja.length * 3 + 24;
      if (bytes + b > MAX_TEXT_BYTES_PER_SESSION) break;
      bytes += b;
      kept.unshift(lines[i]);
    }
    const t: CaptionText = { id, at, lines: kept, bytes };
    enqueue(() => putText(t));
  } catch { /* ignore */ }
}

/**
 * Issue #30: keeps the summary with the run's caption text (same switch, same deletion). Resolves true when it was stored,
 * false when it was not (log or caption text switched off, run deleted, storage failed). Never rejects.
 */
export function saveCaptionSummary(id: string, at: number, s: CaptionSummary): Promise<boolean> {
  if (!id || !oplogEnabled() || !captionTextEnabled() || dropped.has(id)) return Promise.resolve(false);
  return ordered(async () => { await putSummary(id, at, s); return true; }).catch(() => false);
}

// ---- readers and deleters (used by screens, which handle errors themselves) ----
/** All records, with unfinished sessions of other tabs/earlier runs closed at their last save (and saved so). */
export async function listOps(now = Date.now()): Promise<OpRecord[]> {
  const raw = await listOpRecords();
  const closed = closeUnfinished(raw, now, new Set(live.keys()));
  closed.forEach((r, i) => { if (r !== raw[i]) save(r); });
  return closed;
}
export const getCaptionText = (id: string) => getText(id);
/** Deleting also stops running sessions from writing their record or text again. */
function drop(ids: Iterable<string>) {
  for (const id of ids) { if (live.delete(id)) dropped.add(id); }
}
export const deleteOps = (ids: string[]) => {
  ids.forEach((id) => dropped.add(id));
  drop(ids);
  return ordered(() => deleteOpIds(ids));
};
export const deleteAllOps = () => {
  [...live.keys()].forEach((id) => dropped.add(id));
  live.clear();
  return ordered(() => deleteAllOpsDb());
};
export const deleteAllCaptionTexts = () => {
  [...live.keys()].forEach((id) => dropped.add(id));
  return ordered(() => deleteAllTexts());
};

/** Resolves when queued writes are done (tests and page unload helpers). */
export const whenIdle = (): Promise<void> => chain.then(() => undefined);
