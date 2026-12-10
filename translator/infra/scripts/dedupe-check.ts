// Asserts the duplicate grouping (lambda/dedupe/group.ts). Usage: npx tsx scripts/dedupe-check.ts (runs from npm run check)
import { buildReport } from '../lambda/dedupe/group';

let failures = 0;
const ok = (c: boolean, m: string) => { if (!c) { failures++; console.error('FAIL', m); } };
const hex = (n: bigint) => n.toString(16).padStart(16, '0');
const sha = (s: string) => s.repeat(64).slice(0, 64);
let id = 0;
const row = (o: Record<string, any>) => {
  const i = `e${++id}`;
  return { id: i, reportId: 'r1', at: 1000 + id, kind: 'photo', photo: { $blob: `backup/x/blobs/entries/${i}/photo`, type: 'image/jpeg' }, ...o };
};
const H = (s: string, d: bigint) => ({ hash: { sha256: sha(s), dhash: hex(d), v: 1 } });
const sizes = (rows: any[], size = 100) => Object.fromEntries(rows.filter((r) => r?.photo).map((r) => [r.photo.$blob, size]));
const run = (rows: any[], blobs?: Record<string, number>) => buildReport({ createdAt: 5, main: { entries: rows }, blobs: blobs ?? sizes(rows) }, 9);
const flip = (v: bigint, bits: number[]) => bits.reduce((x, b) => x ^ (1n << BigInt(b)), v);
const BASE = 0x0123456789abcdefn;

// exact
{
  const a = row({ at: 10, ...H('a', BASE) }), b = row({ at: 5, ...H('a', BASE) }), c = row({ ...H('b', flip(BASE, [0, 1, 2, 3, 4, 5, 6, 7])) });
  const r = run([a, b, c]);
  ok(r.groups.length === 1 && r.groups[0].kind === 'exact', 'exact group');
  ok(r.groups[0].keep === b.id, 'exact keeps the earliest');
  ok(r.groups[0].members.length === 2 && r.stats.extraCopies === 1, 'exact members');
  ok(r.stats.unhashed === 0 && r.stats.hashed === 3 && r.createdAt === 9 && r.backupCreatedAt === 5 && r.version === 1, 'stats and times');
}
// similar: distance 4 groups, 5 does not; keep the largest
{
  const a = row({ ...H('a', BASE) }), b = row({ ...H('b', flip(BASE, [1, 20, 33, 63])) }), c = row({ ...H('c', flip(BASE, [0, 1, 2, 3, 4])) });
  const r = run([a, b, c], { [a.photo.$blob]: 100, [b.photo.$blob]: 300, [c.photo.$blob]: 100 });
  ok(r.groups.length === 1 && r.groups[0].kind === 'similar', 'similar group');
  const ids = r.groups[0].members.map((m) => m.id);
  ok(ids.includes(a.id) && ids.includes(b.id) && !ids.includes(c.id), 'distance 4 joins, distance 5 does not');
  ok(r.groups[0].keep === b.id, 'similar keeps the largest');
}
// distinct, and a hash that differs only in the last/first chunk is still found
{
  const rows = [row({ ...H('a', BASE) }), row({ ...H('b', ~BASE & 0xffffffffffffffffn) }), row({ ...H('c', flip(BASE, [63])) }), row({ ...H('d', flip(BASE, [0])) })];
  const r = run(rows);
  ok(r.groups.length === 1 && r.groups[0].members.length === 3, 'bit 0 and bit 63 flips are found, complement is not');
}
// near caption: separate, nothing grouped; far apart in time is a normal similar group; non-caption is a normal group
{
  const cap = (at: number, d: bigint, s: string) => row({ at, caption: '字幕: x', ...H(s, d) });
  const r = run([cap(1000, BASE, 'a'), cap(1000 + 30_000, flip(BASE, [3]), 'b')]);
  ok(r.groups.length === 0 && r.nearCaption.length === 1 && r.nearCaption[0].members.length === 2, 'close caption photos go to nearCaption');
  const far = run([cap(1000, BASE, 'a'), cap(1000 + 600_000, flip(BASE, [3]), 'b')]);
  ok(far.groups.length === 1 && far.nearCaption.length === 0, 'caption photos far apart are similar');
  const memo = run([row({ at: 1000, ...H('a', BASE) }), row({ at: 1100, ...H('b', flip(BASE, [3])) })]);
  ok(memo.groups.length === 1 && memo.nearCaption.length === 0, 'non caption photos close in time are similar');
  const exactCap = run([cap(1000, BASE, 'a'), cap(2000, BASE, 'a')]);
  ok(exactCap.groups.length === 1 && exactCap.groups[0].kind === 'exact', 'identical caption photos are exact');
  const m1 = cap(1000, BASE, 'a'), m2 = cap(2000, flip(BASE, [3]), 'b'), m3 = row({ at: 9_000_000, ...H('c', flip(BASE, [5])) });
  const mix = run([m1, m2, m3]);
  ok(mix.groups.length === 1 && mix.nearCaption.length === 0, 'a near caption photo already in a group is not listed twice');
}
// unhashed and junk rows
{
  const rows = [row({}), row({ hash: { sha256: 'zz', dhash: 'zz', v: 1 } }), row({ ...H('a', BASE) }), { id: 't', kind: 'text', at: 1 }, { kind: 'photo' }, null as any];
  const r = run(rows);
  ok(r.stats.photos === 3 && r.stats.unhashed === 2 && r.stats.hashed === 1 && r.groups.length === 0, 'unhashed counted, junk ignored');
  ok(buildReport({}, 1).stats.photos === 0, 'empty file');
}
// 5,000 rows
{
  let s = 12345; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const r64 = () => (BigInt(Math.floor(rnd() * 2 ** 32)) << 32n) | BigInt(Math.floor(rnd() * 2 ** 32));
  const rows: any[] = [];
  for (let i = 0; i < 4800; i++) rows.push(row({ at: i * 1000, ...H(`${i.toString(16)}a`, r64()) }));
  for (let i = 0; i < 100; i++) rows.push(row({ ...H('d' + i.toString(16) + 'f', flip(BigInt('0x' + rows[i].hash.dhash), [2, 40])) })); // similar
  for (let i = 0; i < 100; i++) rows.push(row({ hash: { ...rows[200 + i].hash } })); // exact
  const t = performance.now();
  const r = run(rows);
  const ms = performance.now() - t;
  console.log(`5000 rows: ${ms.toFixed(0)} ms, groups ${r.groups.length}`);
  ok(rows.length === 5000 && r.groups.length >= 200 && r.stats.exactGroups >= 100, '5000 rows grouped');
  ok(ms < 2000, `5000 rows under 2 s (${ms} ms)`);
}
if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('dedupe-check: ok');
