// Asserts the pure rules of the duplicate-photo trash (src/lib/trashPlan.ts, Issue #39 step 8): what may move, the last-copy guard,
// which rows are purged and when. The IndexedDB move/restore/purge itself runs in the browser (qa/tests/ja.dedupe39.spec.ts US324/US325).
// Usage: node scripts/trash-check.mjs (runs from npm run build)
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.RECO_TMP ?? tmpdir(), 'trash-'));
const b = await rolldown({ input: join(root, 'src/lib/trashPlan.ts'), platform: 'node', logLevel: 'silent' });
await b.write({ file: join(dir, 'trashPlan.mjs'), format: 'esm' });
const T = await import(pathToFileURL(join(dir, 'trashPlan.mjs')).href);

let failures = 0;
const D = 86400000;
const ok = (c, m) => { if (!c) { failures++; console.error('FAIL', m); } };
const S = (...a) => new Set(a);
const plan = (groups, present, deletable, selected) => T.planTrash(groups, S(...present), S(...deletable), S(...selected));

ok(T.TRASH_DAYS === 7 && T.TRASH_MS === 7 * 86400000, '7 days');
ok(T.purgeAtFor(1000) === 1000 + 7 * 86400000, 'purge time is 7 days after deletion');

// normal: keep one, move the others
let r = plan([['a', 'b', 'c']], 'abc', 'abc', 'bc');
ok(r.move.join() === 'b,c' && !r.blocked.length, 'two of three move');
// last-copy guard: selecting every member of a group moves none of it
r = plan([['a', 'b']], 'ab', 'ab', 'ab');
ok(!r.move.length && r.blocked.join() === '0', 'all selected: the group is blocked, nothing moves');
// a copy that is not on this device does not count as a kept copy
r = plan([['a', 'b', 'gone']], 'ab', 'ab', 'ab');
ok(!r.move.length && r.blocked.length === 1, 'both local copies selected, third only in the cloud: blocked');
r = plan([['a', 'b', 'gone']], 'ab', 'ab', 'b');
ok(r.move.join() === 'b', 'one local copy stays: ok');
// a changed row (present, not deletable) is never moved, and it counts as a remaining copy
r = plan([['a', 'b']], 'ab', 'a', 'ab');
ok(r.move.join() === 'a' && r.changed.join() === 'b', 'changed row is skipped, the other may move because the changed one remains');
r = plan([['a', 'b']], 'ab', '', 'ab');
ok(!r.move.length && r.changed.length === 2, 'nothing deletable: nothing moves');
// ids in no group are never moved; a missing id is ignored
r = plan([['a', 'b']], 'abz', 'abz', 'bz');
ok(r.move.join() === 'b', 'an id outside every group is not moved');
// the same id in two groups cannot empty the second group
r = plan([['a', 'b'], ['b', 'c']], 'abc', 'abc', 'abc');
{
  const left = ['a', 'b', 'c'].filter((x) => !r.move.includes(x));
  ok(left.length >= 1, 'across overlapping groups, at least one copy remains');
  ok(!r.move.includes('a') || !r.move.includes('b') || !r.move.includes('c'), 'not all three move');
}
// the reviewed case: [a,b],[b,c] with a and b selected must not empty group 1 (and every group keeps a member in every selection)
{
  const groups = [['a', 'b'], ['b', 'c']];
  const all = [...'abc'];
  const sels = [];
  for (let m = 0; m < 8; m++) sels.push(all.filter((_, i) => m & (1 << i)));
  for (const sel of sels) {
    for (const present of [all, ['a', 'b'], ['b', 'c'], ['a', 'c']]) {
      const x = plan(groups, present, present, sel);
      for (const g of groups) {
        const here = g.filter((id) => present.includes(id));
        if (!here.length) continue;
        ok(here.some((id) => !x.move.includes(id)), `groups ${JSON.stringify(groups)} present ${present} selected ${sel}: every group keeps a member (moved ${x.move})`);
      }
      ok(x.move.every((id) => sel.includes(id) && present.includes(id)), 'only selected present ids move');
    }
  }
  r = plan(groups, 'abc', 'abc', 'ab');
  ok(!r.move.includes('a') || !r.move.includes('b') || r.move.length < 2, '[a,b],[b,c] selected a,b: not both move');
}
// same-as-report: size must match; a report SHA-256 must match the local one
ok(T.sameAsReport({ size: 5 }, { size: 5 }), 'size only (old report)');
ok(!T.sameAsReport({ size: 5 }, { size: 6 }), 'size differs');
ok(T.sameAsReport({ size: 5, sha256: 'x' }, { size: 5, sha256: 'x' }), 'same sha');
ok(!T.sameAsReport({ size: 5, sha256: 'x' }, { size: 5, sha256: 'y' }), 'same size, different sha: changed');
ok(!T.sameAsReport({ size: 5, sha256: 'x' }, { size: 5 }), 'report has sha, local has none: cannot confirm');
ok(!T.sameAsReport({ size: 5 }, undefined), 'unknown local');
// clock: the observed clock never goes back and never jumps more than MAX_TICK_MS per open
{
  const C = T.tickClock;
  let c = C(null, 1000);
  ok(c.virtual === 0, 'first open starts at 0');
  c = C(c, 1000 + 30 * 86400000);
  ok(c.virtual === T.MAX_TICK_MS, 'a 30-day forward jump counts 2 days at most');
  const w = c.wall;
  c = C(c, w - 365 * 86400000);
  ok(c.virtual === T.MAX_TICK_MS, 'a clock that went back adds nothing');
}
// purge verdict: wall clock, observed clock and backup must all agree
{
  const row = { id: 'x', deletedAt: 1000, purgeAt: 1000 + 7 * D, deletedV: 0 };
  const V = T.purgeVerdict;
  ok(V(row, 1000 + 7 * D, 7 * D, true) === 'purge', 'all agree: purge');
  ok(V(row, 1000 + 7 * D, 7 * D, false) === 'not-backed-up', 'not in the last backup: kept');
  ok(V(row, 1000 + 7 * D - 1, 7 * D, true) === 'clock', 'observed 7 days but wall clock earlier: kept');
  ok(V(row, 1000 + 30 * D, 2 * D, true) === 'clock', 'wall clock jumped, observed only 2 days: kept');
  ok(V(row, 1000 + 2 * D, 2 * D, true) === 'not-yet', 'plainly early');
  ok(V(row, 1000 - 365 * D, 9 * D, true) !== 'purge', 'clock far in the past: kept');
  ok(V({ id: 'y', deletedAt: 1000, purgeAt: 1000 }, 9e12, 9e12, true) === 'clock', 'a row without an observed delete time is kept');
  ok(V({ id: 'z' }, 9e12, 9e12, true) !== 'purge', 'a row without times is kept');
}
// nothing selected: nothing moves
r = plan([['a', 'b']], 'ab', 'ab', '');
ok(!r.move.length && !r.blocked.length, 'nothing selected');
// duplicates inside a group list do not count as two copies
r = plan([['a', 'a']], 'a', 'a', 'a');
ok(!r.move.length && r.blocked.length === 1, 'a group listing the same id twice still has one copy');

// purge selection: only rows whose purge time has passed
const rows = [{ id: 'old', purgeAt: 1000 }, { id: 'edge', purgeAt: 2000 }, { id: 'new', purgeAt: 3000 }, { id: 'bad' }, { id: 'nan', purgeAt: NaN }, { id: 'str', purgeAt: '0' }];
ok(T.expiredIds(rows, 1999).join() === 'old', 'before the purge time: only the older row');
ok(T.expiredIds(rows, 2000).join() === 'old,edge', 'at the purge time: purged');
ok(T.expiredIds(rows, 3000).join() === 'old,edge,new', 'later rows follow; rows without a valid time are never purged');
ok(!T.expiredIds([{ id: 'x', purgeAt: T.purgeAtFor(5 * D) }], 5 * D + 7 * D - 1).length, '1 ms before 7 days: kept');
ok(T.expiredIds([{ id: 'x', purgeAt: T.purgeAtFor(5 * D) }], 5 * D + 7 * D).length === 1, 'exactly 7 days: purged');

if (failures) { console.error(`${failures} trash check(s) failed`); process.exit(1); }
console.log('trash-check: ok');
