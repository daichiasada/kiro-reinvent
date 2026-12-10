// Pure duplicate-photo grouping (Issue #39). No I/O: the Lambda (index.ts) and the check script both use it.
// It only reads the rows of backup/<identityId>/data.json and reports; nothing here deletes or changes anything.
type Row = Record<string, any>;

export const DHASH_MAX_DISTANCE = 4;
/** Caption-tab photos taken within this many ms of each other with a similar picture are "close in time", not duplicates. */
export const NEAR_CAPTION_MS = 60_000;
export const REPORT_VERSION = 1;

export interface Member { id: string; reportId: string; at: number; takenAt?: number; size: number; sha256?: string }
export interface Group { kind: 'exact' | 'similar'; members: Member[]; keep: string }
export interface NearGroup { members: Member[] }
export interface Stats { rows: number; photos: number; hashed: number; unhashed: number; exactGroups: number; similarGroups: number; nearCaptionGroups: number; extraCopies: number }
export interface Report { version: number; createdAt: number; backupCreatedAt: number; groups: Group[]; nearCaption: NearGroup[]; stats: Stats }

const SHA_RE = /^[0-9a-f]{64}$/;
const DHASH_RE = /^[0-9a-f]{16}$/;

interface Item extends Omit<Member, 'sha256'> { sha: string; hi: number; lo: number; caption: boolean }

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

class UnionFind {
  private p: number[];
  constructor(n: number) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(i: number): number { while (this.p[i] !== i) { this.p[i] = this.p[this.p[i]]; i = this.p[i]; } return i; }
  union(a: number, b: number) { const x = this.find(a), y = this.find(b); if (x !== y) this.p[Math.max(x, y)] = Math.min(x, y); }
}

const byOrder = (a: Member, b: Member) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const toMember = ({ id, reportId, at, takenAt, size, sha }: Item): Member => (takenAt === undefined ? { id, reportId, at, size, sha256: sha } : { id, reportId, at, takenAt, size, sha256: sha });

/** Builds the report from a parsed data.json. Rows without a valid hash are counted as `unhashed` and never grouped. */
export function buildReport(file: { createdAt?: number; main?: Record<string, Row[]>; blobs?: Record<string, number> }, now: number): Report {
  const rows = Array.isArray(file.main?.entries) ? file.main!.entries : [];
  const blobs = file.blobs ?? {};
  const items: Item[] = [];
  let photos = 0;
  for (const r of rows) {
    if (!r || r.kind !== 'photo' || typeof r.id !== 'string' || !r.photo) continue;
    photos++;
    const h = r.hash;
    if (!h || typeof h.sha256 !== 'string' || typeof h.dhash !== 'string' || !SHA_RE.test(h.sha256) || !DHASH_RE.test(h.dhash)) continue;
    const key = typeof r.photo?.$blob === 'string' ? r.photo.$blob : '';
    const size = typeof blobs[key] === 'number' ? blobs[key] : 0;
    items.push({
      id: r.id, reportId: typeof r.reportId === 'string' ? r.reportId : '', at: Number(r.at) || 0,
      ...(typeof r.takenAt === 'number' ? { takenAt: r.takenAt } : {}), size,
      sha: h.sha256, hi: parseInt(h.dhash.slice(0, 8), 16) >>> 0, lo: parseInt(h.dhash.slice(8), 16) >>> 0,
      caption: typeof r.caption === 'string' && r.caption.startsWith('字幕'),
    });
  }
  const n = items.length;
  const main = new UnionFind(n);
  const near = new UnionFind(n);
  const exactEdge = new Set<number>();

  // Exact: identical SHA-256.
  const bySha = new Map<string, number>();
  items.forEach((it, i) => {
    const j = bySha.get(it.sha);
    if (j === undefined) bySha.set(it.sha, i);
    else { main.union(i, j); exactEdge.add(i); exactEdge.add(j); }
  });

  // Similar: Hamming distance <= 4 on 64 bits. By the pigeonhole principle two hashes that differ in at most 4 bits
  // agree on at least one of 5 chunks, so only items sharing a chunk value are compared (about O(n) for real photos).
  const CH = [[0, 13], [13, 13], [26, 13], [39, 13], [52, 12]];
  const chunk = (it: Item, c: number) => {
    const [start, len] = CH[c];
    let v = 0n;
    const full = (BigInt(it.hi) << 32n) | BigInt(it.lo);
    v = (full >> BigInt(64 - start - len)) & ((1n << BigInt(len)) - 1n);
    return Number(v);
  };
  const seen = new Set<number>();
  for (let c = 0; c < CH.length; c++) {
    const buckets = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const v = chunk(items[i], c);
      const b = buckets.get(v);
      if (b) b.push(i); else buckets.set(v, [i]);
    }
    for (const b of buckets.values()) {
      for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
        const i = b[x], j = b[y];
        const pairKey = i * n + j;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const a = items[i], d = items[j];
        if (a.sha === d.sha) continue; // already exact
        if (popcount((a.hi ^ d.hi) >>> 0) + popcount((a.lo ^ d.lo) >>> 0) > DHASH_MAX_DISTANCE) continue;
        if (a.caption && d.caption && Math.abs(a.at - d.at) <= NEAR_CAPTION_MS) near.union(i, j);
        else main.union(i, j);
      }
    }
  }

  const comps = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = main.find(i);
    const l = comps.get(r);
    if (l) l.push(i); else comps.set(r, [i]);
  }
  const groups: Group[] = [];
  const inGroup = new Set<number>();
  for (const idx of comps.values()) {
    if (idx.length < 2) continue;
    idx.forEach((i) => inGroup.add(i));
    const members = idx.map((i) => items[i]).sort(byOrder);
    const exact = members.every((m) => m.sha === members[0].sha);
    // exact copies: keep the earliest. Look-alikes: keep the largest file (most detail), earliest on a tie.
    const keep = exact ? members[0] : [...members].sort((a, b) => b.size - a.size || byOrder(a, b))[0];
    groups.push({ kind: exact ? 'exact' : 'similar', members: members.map(toMember), keep: keep.id });
  }
  groups.sort((a, b) => a.members[0].at - b.members[0].at);

  // Close-in-time caption photos: never preselected, and never shown again when a photo is already in a duplicate group.
  const nearComps = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (inGroup.has(i)) continue;
    const r = near.find(i);
    const l = nearComps.get(r);
    if (l) l.push(i); else nearComps.set(r, [i]);
  }
  const nearCaption: NearGroup[] = [];
  for (const idx of nearComps.values()) if (idx.length > 1) nearCaption.push({ members: idx.map((i) => items[i]).sort(byOrder).map(toMember) });
  nearCaption.sort((a, b) => a.members[0].at - b.members[0].at);

  const stats: Stats = {
    rows: rows.length, photos, hashed: n, unhashed: photos - n,
    exactGroups: groups.filter((g) => g.kind === 'exact').length,
    similarGroups: groups.filter((g) => g.kind === 'similar').length,
    nearCaptionGroups: nearCaption.length,
    extraCopies: groups.reduce((s, g) => s + g.members.length - 1, 0),
  };
  return { version: REPORT_VERSION, createdAt: now, backupCreatedAt: Number(file.createdAt) || 0, groups, nearCaption, stats };
}
