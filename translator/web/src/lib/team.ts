import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { BatchWriteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getCurrentUser } from 'aws-amplify/auth';
import { getConfig } from '../config';
import { ddb, myIdentityId, s3 } from './aws';
import { toJpeg } from './image';
import { distanceM, placeById, placeOfEvent, venueAt } from './venues';

/**
 * Team position/check-in retention. 30 days (owner-approved, Issue #37 follow-up) — a bounded
 * privacy-preserving window, not unlimited.
 *
 * New rows write `expiresAt = ts + DAY_MS`. The DynamoDB TTL uses that same `expiresAt` attribute,
 * so the table needs no schema change; existing items keep the expiry they were written with.
 */
export const TEAM_RETENTION_DAYS = 30;
export const DAY_MS = TEAM_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const COLORS = ['#f472b6', '#38bdf8', '#facc15', '#4ade80', '#fb923c', '#a78bfa', '#f87171', '#2dd4bf'];

export interface Profile {
  id: string;
  name: string;
  color: string;
  ts: number;
}

export interface PosEvent {
  id: string; // owner identity ID
  ts: number;
  kind: 'gps' | 'checkin';
  lat?: number;
  lng?: number;
  acc?: number;
  venue?: string;
  mapId?: string;
  x?: number;
  y?: number;
  note?: string;
}

const table = () => getConfig().locationTable;

// ---------- Profiles ----------
export function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

export async function defaultName(): Promise<string> {
  try {
    const u = await getCurrentUser();
    return (u.signInDetails?.loginId ?? u.username).split('@')[0].split('+')[0];
  } catch {
    return 'me';
  }
}

export async function saveProfile(name: string): Promise<Profile> {
  const id = await myIdentityId();
  const p: Profile = { id, name: name.trim().slice(0, 24) || (await defaultName()), color: colorFor(id), ts: Date.now() };
  await ddb().send(new PutCommand({ TableName: table(), Item: { pk: id, sk: 'PROFILE', g: 'profile', ts: p.ts, name: p.name, color: p.color } }));
  return p;
}

export async function listProfiles(): Promise<Profile[]> {
  const items = await queryAll({ g: 'profile', since: 0 });
  return items.map((i) => ({ id: i.pk as string, name: i.name as string, color: i.color as string, ts: i.ts as number }));
}

// ---------- Position events (30 days) ----------
export async function postEvent(e: Omit<PosEvent, 'id' | 'ts'>): Promise<PosEvent> {
  const id = await myIdentityId();
  const ts = Date.now();
  const venue = e.venue ?? (e.lat !== undefined && e.lng !== undefined ? venueAt(e.lat, e.lng)?.id : undefined);
  const item = { pk: id, sk: `pos#${ts}`, g: 'pos', ts, expiresAt: Math.floor((ts + DAY_MS) / 1000), ...e, venue };
  await ddb().send(new PutCommand({ TableName: table(), Item: item }));
  return { ...e, id, ts, venue };
}

/** Team events newer than `since`, never older than the 30-day retention window (TTL deletion is asynchronous). */
export async function listEvents(since = 0): Promise<PosEvent[]> {
  const items = await queryAll({ g: 'pos', since: Math.max(since, Date.now() - DAY_MS) });
  return items.map(({ pk, sk: _sk, g: _g, expiresAt: _e, ...rest }) => ({ id: pk, ...rest }) as PosEvent);
}

async function queryAll({ g, since }: { g: string; since: number }) {
  const out: Record<string, unknown>[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await ddb().send(
      new QueryCommand({
        TableName: table(),
        IndexName: 'byTime',
        KeyConditionExpression: 'g = :g AND ts > :since',
        ExpressionAttributeValues: { ':g': g, ':since': since },
        ExclusiveStartKey,
      }),
    );
    out.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

/** Deletes all of my position history (profile is kept). */
export async function deleteMyHistory(): Promise<number> {
  const id = await myIdentityId();
  const keys: { pk: string; sk: string }[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await ddb().send(
      new QueryCommand({
        TableName: table(),
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': id, ':p': 'pos#' },
        ProjectionExpression: 'pk, sk',
        ExclusiveStartKey,
      }),
    );
    keys.push(...((r.Items ?? []) as { pk: string; sk: string }[]));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  for (let i = 0; i < keys.length; i += 25) {
    await ddb().send(new BatchWriteCommand({ RequestItems: { [table()]: keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } })) } }));
  }
  return keys.length;
}

// ---------- History analysis ----------
export interface Transition {
  id: string;
  ts: number;
  text: string;
  kind: 'enter' | 'leave' | 'checkin';
}

/** Display text of a history line. Older stored strings may start with an emoji or arrow ("📍 Venetian 6F"); drop it, the icon comes from `kind`. */
export const historyText = (text: string) => text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D→\s]+/u, '');

/** Venue changes and check-ins, newest first. */
export function transitions(events: PosEvent[], mapName: (id: string) => string | undefined): Transition[] {
  const out: Transition[] = [];
  const last = new Map<string, string | null>();
  for (const e of events.toSorted((a, b) => a.ts - b.ts)) {
    if (e.kind === 'checkin') {
      const where = [placeById(e.venue)?.short, e.mapId && mapName(e.mapId)].filter(Boolean).join(' ');
      out.push({ id: e.id, ts: e.ts, kind: 'checkin', text: `${where}${e.note ? `「${e.note}」` : ''}` });
      continue;
    }
    if ((e.acc ?? 0) > 100) continue; // too vague to decide
    const v = placeOfEvent(e)?.id ?? e.venue ?? null;
    if (last.has(e.id) && last.get(e.id) === v) continue;
    const prev = last.get(e.id);
    last.set(e.id, v);
    if (v) out.push({ id: e.id, ts: e.ts, kind: 'enter', text: `${placeById(v)?.name ?? v} に入場` });
    else if (prev) out.push({ id: e.id, ts: e.ts, kind: 'leave', text: `${placeById(prev)?.short ?? prev} を出発` });
  }
  return out.reverse();
}

/** Walked distance from GPS points (ignores inaccurate points and jumps). */
export function walkedMeters(events: PosEvent[]): number {
  let total = 0;
  let prev: PosEvent | undefined;
  for (const e of events) {
    if (e.kind !== 'gps' || e.lat === undefined || e.lng === undefined || (e.acc ?? 0) > 50) continue;
    if (prev) {
      const d = distanceM(prev as { lat: number; lng: number }, e as { lat: number; lng: number });
      if (d < 2000) total += d;
    }
    prev = e;
  }
  return total;
}

export function ago(ts: number, now = Date.now()) {
  const m = Math.round((now - ts) / 60000);
  if (m < 1) return 'たった今';
  if (m < 60) return `${m}分前`;
  return `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}前`;
}

// ---------- Floor maps (shared screenshots in S3) ----------
export interface FloorMap {
  key: string;
  id: string;
  venue: string;
  name: string;
  /** Floor number (1 = ground). Undefined for overview maps (property map, entrances…). */
  level?: number;
}

/** "2F", "B1F", or "全体図" for maps without a floor. */
export const floorLabel = (level?: number) => (level === undefined ? '全体図' : level < 0 ? `B${-level}F` : `${level}F`);

/** Floors top-down, then overview maps — the order used by the building view. */
export function sortFloors(maps: FloorMap[]): FloorMap[] {
  return maps.toSorted((a, b) => (b.level ?? -99) - (a.level ?? -99) || a.name.localeCompare(b.name));
}

const PREFIX = 'floormaps/';

// Key: floormaps/<venue>/<id>__[L<level>__]<encoded name>.jpg
function parseKey(key: string): FloorMap | undefined {
  const m = /^floormaps\/([^/]+)\/([^_]+)__(?:L(-?\d+)__)?(.+)\.jpg$/.exec(key);
  return m ? { key, venue: m[1], id: m[2], level: m[3] === undefined ? undefined : Number(m[3]), name: decodeURIComponent(m[4]) } : undefined;
}

export async function listFloorMaps(): Promise<FloorMap[]> {
  const r = await s3().send(new ListObjectsV2Command({ Bucket: getConfig().floorMapBucket, Prefix: PREFIX }));
  return (r.Contents ?? []).map((o) => parseKey(o.Key!)).filter((m): m is FloorMap => !!m);
}

export async function uploadFloorMap(file: Blob, name: string, venue: string, level?: number): Promise<FloorMap> {
  const id = crypto.randomUUID().slice(0, 8);
  const lv = level === undefined ? '' : `L${level}__`;
  const key = `${PREFIX}${venue}/${id}__${lv}${encodeURIComponent(name.trim() || floorLabel(level))}.jpg`;
  const jpeg = await toJpeg(file, 2400, 0.85);
  await s3().send(
    new PutObjectCommand({ Bucket: getConfig().floorMapBucket, Key: key, Body: new Uint8Array(await jpeg.arrayBuffer()), ContentType: 'image/jpeg' }),
  );
  return parseKey(key)!;
}

const urlCache = new Map<string, Promise<string>>();
export function floorMapUrl(key: string): Promise<string> {
  let p = urlCache.get(key);
  if (!p) {
    p = s3()
      .send(new GetObjectCommand({ Bucket: getConfig().floorMapBucket, Key: key }))
      .then(async (r) => URL.createObjectURL(new Blob([(await r.Body!.transformToByteArray()) as BlobPart], { type: 'image/jpeg' })));
    p.catch(() => urlCache.delete(key));
    urlCache.set(key, p);
  }
  return p;
}
