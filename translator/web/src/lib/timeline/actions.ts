import { deleteEntry, updateEntry, type Entry } from '../db';
import { deletePlan, listPlans, nextPlan, savePlan, type PlanStatus } from '../events';
import { deleteAskThread, deleteCamShot, deleteConvSession } from '../history';
import { deleteOps } from '../oplog/log';
import { deleteOverride, listOverrides, saveOverride } from './locLog';
import { isOpKind, type Override, type TimelineItem } from './types';

/** Merges a change into the stored edit for an item (creates it when missing). */
export async function patchOverride(id: string, patch: Partial<Override>) {
  const old = (await listOverrides()).find((o) => o.id === id);
  const next: Override = { ...(old ?? { id }), ...patch, id };
  // `attachTo: undefined` means "back to automatic"
  if (patch.attachTo === undefined && 'attachTo' in patch) delete next.attachTo;
  // `linkEvent: undefined` means "back to automatic"
  if (patch.linkEvent === undefined && 'linkEvent' in patch) delete next.linkEvent;
  await saveOverride(next);
}

/** Makes `photoId` the cover of its photo group: sets the flag on it and clears it on the other members. */
export async function setCover(photoId: string, memberIds: string[]) {
  if (!memberIds.includes(photoId)) return;
  const list = await listOverrides();
  for (const id of memberIds) {
    if (id === photoId) continue;
    const o = list.find((x) => x.id === id);
    if (o?.cover) await saveOverride({ ...o, cover: false });
  }
  await patchOverride(photoId, { cover: true });
}

/** Answers "did you attend?" for a planned session. */
export async function answerPlan(eventId: string, status: Extract<PlanStatus, 'attended' | 'skipped'>) {
  const old = (await listPlans()).find((p) => p.eventId === eventId);
  const next = nextPlan(old, eventId, status, status === 'attended' ? { via: 'manual' } : undefined);
  if (next) await savePlan(next);
  else await deletePlan(eventId);
}

/** Whether the item can be deleted from the device (derived stays and sessions can only be hidden). */
export const canDelete = (it: TimelineItem) => (it.kind === 'stay' ? it.refs[0]?.type === 'manual' : ['entry', 'cam', 'conv', 'ask'].includes(it.refs[0]?.type ?? '') || (isOpKind(it.kind) && !!it.ops?.some((o) => !o.id.startsWith('bf:'))));

/** Deletes the source data of an item (memo, photo, camera shot, conversation, question or manual entry). */
export async function deleteSource(it: TimelineItem) {
  const r = it.refs[0];
  if (!r) return;
  if (isOpKind(it.kind)) {
    // Only the log record goes; the memo, report or conversation it points to stays.
    await deleteOps((it.ops ?? []).map((o) => o.id).filter((id) => !id.startsWith('bf:')));
    await deleteOverride(it.id);
    return;
  }
  if (r.type === 'entry') await deleteEntry(r.id);
  else if (r.type === 'cam') await deleteCamShot(r.id);
  else if (r.type === 'conv') await deleteConvSession(r.id);
  else if (r.type === 'ask') await deleteAskThread(r.id);
  else if (r.type === 'manual') await deleteOverride(r.id);
  else return;
  if (r.type !== 'manual') await deleteOverride(it.id);
}

/** Saves the text of a memo or the caption of a photo. */
export async function editEntryText(entry: Entry, text: string) {
  // Re-read inside the write (one transaction): a copy of the entry held by the UI may predate a crop or another edit.
  await updateEntry(entry.id, (cur) => (cur.kind === 'photo' ? { ...cur, caption: text } : { ...cur, text }));
}
