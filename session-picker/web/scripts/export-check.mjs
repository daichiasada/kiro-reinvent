// Build-time check: the CSV and ICS the UI writes must parse with the re:Translate importer (eventsParse.ts).
// scripts/vendor/eventsParse.ts + venues.ts are read-only copies of reinvent-translator/web/src/lib (warns if the original drifted).
import { build } from 'esbuild';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(process.env.CORE_TMP ?? tmpdir(), 'export-'));
const bundle = async (entry, name) => {
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(dir, name), logLevel: 'silent' });
  return import(pathToFileURL(join(dir, name)).href);
};
const X = await bundle(join(root, 'src/exports.ts'), 'exports.mjs');
const P = await bundle(join(root, 'scripts/vendor/eventsParse.ts'), 'parse.mjs');

for (const f of ['eventsParse.ts', 'venues.ts']) {
  const orig = `/projects/sandbox/reinvent-translator/web/src/lib/${f}`;
  if (existsSync(orig) && readFileSync(orig, 'utf8') !== readFileSync(join(root, 'scripts/vendor', f), 'utf8')) console.log(`  WARN: scripts/vendor/${f} differs from the translator original; re-copy and re-run`);
}

const events = JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).events;
const ja = JSON.parse(readFileSync(join(root, 'src/data/titlesJa.json'), 'utf8'));
let failures = 0;
let quiet = false;
const check = (ok, msg) => { if (!ok) { failures++; if (!quiet && failures <= 20) console.log(`  FAIL: ${msg}`); } };

const item = (e, extra = {}) => ({
  id: e.id, code: e.code ?? '', title: e.title, titleJa: ja[e.id] ?? e.title, start: e.start, end: e.end, room: e.room ?? '', venueId: e.venueId ?? '',
  track: '', level: 300, format: '', reason: 'テスト, "引用"; 改行\nあり', source: 'ai', ...extra,
});
// Every catalog event with a start/end, plus awkward titles (commas, quotes, newlines, long Japanese, formula prefix).
const real = events.filter((e) => e.start && e.end).map((e) => item(e));
const odd = [
  item(events[0], { id: 'x1', title: 'A, "quoted" title; with\nnewline', titleJa: '「引用」, カンマ; 改行', code: 'ZZZ101' }),
  item(events[1], { id: 'x2', titleJa: 'あ'.repeat(120), code: 'ZZZ102' }),
  item(events[2], { id: 'x3', code: '', titleJa: '=SUM(A1)', title: '=SUM(A1)' }),
];
const days = [{ date: '2026-12-01', items: [...real, ...odd] }];
const all = days[0].items;

const sameInstant = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) < 1000;
function compare(kind, parsed, expect) {
  check(parsed.errors.length === 0, `${kind}: parse errors ${JSON.stringify(parsed.errors.slice(0, 3))}`);
  check(parsed.events.length === expect.length, `${kind}: ${parsed.events.length} parsed vs ${expect.length} written`);
  parsed.events.forEach((p, i) => {
    const e = expect[i];
    if (!e) return;
    const title = X.eventTitle(e).replace(/\s+/g, ' ');
    check(p.title === title, `${kind}[${i}] title ${JSON.stringify(p.title)} vs ${JSON.stringify(title)}`);
    check(sameInstant(p.start, e.start), `${kind}[${i}] start ${p.start} vs ${e.start}`);
    check(sameInstant(p.end, e.end), `${kind}[${i}] end ${p.end} vs ${e.end}`);
    const known = ['venetian', 'caesars-forum', 'caesars-palace', 'wynn', 'mgm'].includes(e.venueId);
    // ICS has one free-text LOCATION: "Encore Ballroom" legitimately resolves to encore. Wynn and Encore are one resort.
    const grp = (v) => (v === 'encore' ? 'wynn' : v);
    check(known ? (kind.startsWith('csv') ? p.venueId === e.venueId : grp(p.venueId) === grp(e.venueId)) : true, `${kind}[${i}] venue ${p.venueId} vs ${e.venueId} (${e.room})`);
  });
}

const csv = X.toCsv(days);
check(csv.startsWith('\uFEFFtitle,start,end,venue,room\r\n'), 'csv header');
const csvP = P.parseAny(csv.replace(/^\uFEFF/, ''));
compare('csv', csvP, all);
// CSV keeps the room text exactly (without the venue prefix).
csvP.events.forEach((p, i) => { const e = all[i]; if (['venetian', 'caesars-forum', 'caesars-palace', 'wynn', 'mgm'].includes(e.venueId)) check(p.room === e.room.split(' / ').slice(1).join(' / '), `csv[${i}] room ${p.room}`); });
compare('csv+bom', P.parseCsv(csv), all);

const ics = X.toIcs(days, new Date('2026-11-23T00:00:00Z'));
check(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'), 'ics frame');
check(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'ics line longer than 75 octets');
compare('ics', P.parseAny(ics), all);

// Source link: ICS carries URL and DESCRIPTION, CSV gains no column.
const unfolded = ics.replace(/\r\n /g, '');
const withCode = all.filter((e) => /^[A-Za-z]{2,5}\d{2,4}/.test(e.code));
check((unfolded.match(/^URL:https:\/\/registration\.awsevents\.com\/[^\r\n]*\?search=/gm) ?? []).length === withCode.length, 'ics URL count');
check(unfolded.includes('URL:https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog?search=ZZZ101'), 'ics URL for ZZZ101');
check(!/https?:/.test(csv.split('\r\n')[0]) && csv.split('\r\n')[0].split(',').length === 5, 'csv columns unchanged');

// Negative: the checks must fail on broken output (so a parser that returns nothing cannot pass).
const before = failures;
quiet = true;
compare('neg-csv', P.parseAny(csv.replace(/^\uFEFF/, '').replace('title,start,end,venue,room', 'name,begin,finish')), all);
compare('neg-ics', P.parseAny(ics.replace(/DTSTART:/g, 'DTSTRT:')), all);
const negHits = failures - before;
failures = before;
quiet = false;
check(negHits > 0, 'negative control did not fail: the export check is not effective');

if (failures) { console.log(`export-check: ${failures} failure(s)`); process.exit(1); }
console.log(`export-check: ok (${all.length} events x CSV and ICS parse with eventsParse.ts; negative controls failed as expected)`);
