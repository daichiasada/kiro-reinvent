// The re:Voice operations. Each one reuses the shared libraries of re:Translate (same IndexedDB v4,
// same Cognito identity), so what is done here shows up in the main app. Every function returns
// the text that is spoken back; screen-only results (floor map, camera) are passed to callbacks.
import { signOut as amplifySignOut } from 'aws-amplify/auth';
import { myIdentityId } from '../lib/aws';
import { deleteEntry, ensureCurrentReport, getCurrentReportId, getReport, listEntries, listReports, newId, saveEntry, type Entry } from '../lib/db';
import { endMs, listPlans, listUserEvents, loadBundled, startMs, type AppEvent } from '../lib/events';
import { laParts } from '../lib/eventsParse';
import { attachExplain, saveCamShot } from '../lib/history';
import { toJpeg } from '../lib/image';
import { ago, DAY_MS, floorMapUrl, listEvents, listFloorMaps, listProfiles, type FloorMap, type PosEvent, type Profile } from '../lib/team';
import { venueById } from '../lib/venues';
import { captureFrame, explainImage } from '../lib/vision';
import { speakable, type VenueId } from './intentRules';

/** "2階" / "地下1階" for speech (Polly reads "2F" oddly); the screen uses floorLabel(). */
export const spokenFloor = (level?: number) => (level === undefined ? '全体図' : level < 0 ? `地下${-level}階` : `${level}階`);
const venueShort = (id?: string) => venueById(id)?.short ?? id ?? '';

// ---------- (1) next session ----------
function laWhen(ms: number, now: number): string {
  const p = laParts(ms);
  const [, m, d] = p.date.split('-').map(Number);
  const [h, mi] = p.time.split(':').map(Number);
  const day = p.date === laParts(now).date ? '' : `${m}月${d}日の `;
  return `${day}${h}時${mi ? `${mi}分` : ''}`;
}

function describe(e: AppEvent): string {
  // Catalog rooms often start with the venue ("Venetian / Level 2 / ..."): do not say it twice.
  const venue = venueShort(e.venueId);
  const where = (e.room && venue && e.room.startsWith(venue) ? [e.room] : [venue, e.room]).filter(Boolean).join(' の ');
  return `${where ? `${where}、` : ''}タイトル ${e.titleJa ?? e.title}`;
}

export async function nextSession(now = Date.now()): Promise<string> {
  const [bundled, mine, plans] = await Promise.all([loadBundled(), listUserEvents(), listPlans()]);
  const planned = new Set(plans.filter((p) => p.status === 'planned').map((p) => p.eventId));
  const upcoming = [...bundled.events, ...mine]
    .filter((e) => planned.has(e.id) && endMs(e) > now)
    .sort((a, b) => startMs(a) - startMs(b));
  if (!upcoming.length) return '参加予定のセッションはありません。イベントタブで参加予定を付けると、ここで読み上げます。';
  const current = upcoming.find((e) => startMs(e) <= now);
  const next = upcoming.find((e) => startMs(e) > now);
  const parts: string[] = [];
  if (current) parts.push(`いま ${current.titleJa ?? current.title} の途中です。`);
  if (next) parts.push(`次は ${laWhen(startMs(next), now)}から、${describe(next)} です。`);
  else parts.push('このあとの参加予定はありません。');
  return parts.join('');
}

// ---------- (2) floor map ----------
export interface FloorResult {
  venueId: VenueId;
  venueName: string;
  map?: FloorMap;
  url?: string;
  /** /?tab=map&venue=..&floor=.. for the main app's 位置 tab. */
  link: string;
}

export async function openFloor(venueId: VenueId, floor: number | undefined): Promise<{ reply: string; result: FloorResult }> {
  const all = await listFloorMaps();
  const maps = all.filter((m) => m.venue === venueId);
  const name = venueShort(venueId);
  const base = `/?tab=map&venue=${encodeURIComponent(venueId)}`;
  const levels = [...new Set(maps.filter((m) => m.level !== undefined).map((m) => m.level!))].sort((a, b) => a - b);
  if (!maps.length) {
    return { reply: `${name} のフロア図はまだ登録されていません。re:Translate の位置タブから追加できます。`, result: { venueId, venueName: name, link: base } };
  }
  let map: FloorMap | undefined;
  if (floor !== undefined) {
    map = maps.find((m) => m.level === floor);
    if (!map) {
      const have = levels.length ? `登録されているのは ${levels.map(spokenFloor).join('、')} です。` : '階のあるフロア図は登録されていません。';
      return { reply: `${name} の ${spokenFloor(floor)} のフロア図はありません。${have}`, result: { venueId, venueName: name, link: `${base}&floor=${floor}` } };
    }
  } else {
    // No floor asked: the lowest floor, else the first overview map.
    map = maps.filter((m) => m.level !== undefined).sort((a, b) => a.level! - b.level!)[0] ?? maps[0];
  }
  const url = await floorMapUrl(map.key);
  const link = map.level === undefined ? base : `${base}&floor=${map.level}`;
  return { reply: `${name} ${spokenFloor(map.level)} のフロア図を表示しました。`, result: { venueId, venueName: name, map, url, link } };
}

// ---------- (4) memo ----------
export async function saveMemo(text: string): Promise<string> {
  const r = await ensureCurrentReport();
  await saveEntry({ id: newId(), reportId: r.id, at: Date.now(), kind: 'text', text });
  return `メモに保存しました。${text.length > 60 ? `${text.slice(0, 60)}、以下略` : text}`;
}

/**
 * Latest text or photo entry of the current report (the one the メモ tab shows first). When no
 * report is open (the メモ tab is back on the report list), the newest entry of the most recently
 * updated report, so 「最後のメモを消して」 still finds what 「メモ、…」 saved. The spoken confirmation
 * reads the entry before anything is deleted.
 */
export async function lastMemo(): Promise<Entry | undefined> {
  const id = getCurrentReportId();
  const r = id ? await getReport(id) : undefined;
  if (r) return (await listEntries(r.id)).at(-1);
  for (const report of await listReports()) {
    const last = (await listEntries(report.id)).at(-1);
    if (last) return last;
  }
  return undefined;
}

export const memoSnippet = (e: Entry) => (e.kind === 'photo' ? `写真${e.caption ? ` ${e.caption.slice(0, 20)}` : ''}` : (e.text ?? '').slice(0, 30));

export async function deleteMemo(e: Entry): Promise<string> {
  await deleteEntry(e.id);
  return `最後のメモ「${memoSnippet(e)}」を削除しました。`;
}

// ---------- (5) colleagues ----------
const normName = (s: string) => s.normalize('NFKC').toLowerCase().replace(/(さん|くん|君|ちゃん|様|氏)$/, '').replace(/\s+/g, '');

export async function whereColleague(name?: string, now = Date.now()): Promise<string> {
  const [me, profiles, events, maps] = await Promise.all([myIdentityId(), listProfiles(), listEvents(now - DAY_MS), listFloorMaps().catch(() => [] as FloorMap[])]);
  const latest = new Map<string, PosEvent>();
  for (const e of events) {
    if (e.ts < now - DAY_MS) continue; // never read positions older than the 30-day retention
    const cur = latest.get(e.id);
    if (!cur || e.ts > cur.ts) latest.set(e.id, e);
  }
  let people: Profile[] = profiles.filter((p) => p.id !== me);
  if (name) {
    const n = normName(name);
    people = people.filter((p) => {
      const pn = normName(p.name);
      return pn.includes(n) || n.includes(pn);
    });
    if (!people.length) return `${name}さんというメンバーは見つかりません。`;
  }
  const lines = people
    .filter((p) => latest.has(p.id))
    .sort((a, b) => latest.get(b.id)!.ts - latest.get(a.id)!.ts)
    .slice(0, 5)
    .map((p) => {
      const e = latest.get(p.id)!;
      const level = e.mapId ? maps.find((m) => m.id === e.mapId)?.level : undefined;
      const where = e.venue ? `${venueShort(e.venue)}${level !== undefined ? ` ${spokenFloor(level)}` : ''}` : '会場の外';
      return `${p.name}さんは ${where}、${ago(e.ts, now)}。`;
    });
  if (!lines.length) return name ? `${people[0].name}さんは位置を共有していません。` : '位置を共有している同僚はいません。';
  return lines.join('');
}

// ---------- (6) camera ----------
export interface CameraUpdate {
  stream?: MediaStream;
  image?: string;
  text?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function explainCamera(question: string | undefined, onUpdate: (u: CameraUpdate) => void, signal?: AbortSignal): Promise<string> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  let frame;
  try {
    onUpdate({ stream });
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    for (let i = 0; i < 50 && video.videoWidth === 0; i++) await sleep(100);
    if (video.videoWidth === 0) throw new Error('カメラの映像を受け取れませんでした');
    await sleep(700); // let exposure and focus settle
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    frame = await captureFrame(video);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
  onUpdate({ stream: undefined, image: frame.url });
  const shown = question ?? 'これは何ですか?';
  const ask = `${shown}\n音声で読み上げます。箇条書きや記号を使わず、3 文以内の短い日本語で答えてください。`;
  let text = '';
  await explainImage(frame, ask, (d) => {
    text += d;
    onUpdate({ text });
  }, signal);
  // Same record as the camera tab's AI 解説, so it shows in the main app's カメラ history.
  try {
    const image = new Blob([frame.bytes as BlobPart], { type: 'image/jpeg' });
    const thumb = await toJpeg(image, 240, 0.7);
    const id = newId();
    await saveCamShot({ id, at: Date.now(), image, thumb, width: frame.width, height: frame.height, boxes: [] });
    await attachExplain(id, { question: shown, text });
  } catch (err) {
    console.warn('camera history save failed', err);
  }
  return speakable(text) || '説明を作れませんでした。';
}

// ---------- (8) sign out ----------
export const signOut = () => amplifySignOut();
