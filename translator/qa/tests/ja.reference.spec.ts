import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type APIRequestContext, type Browser, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// Issue #35: 参照モード. 社員に自分の re:Invent の記録を見せるための、安全な既定値つきの共有スナップショット (v2) と、PC 向けの閲覧画面。
// 共有は /share/#<id> の読み取り専用ビューアで開く。会話・位置の座標・操作ログ・写真の元データ・字幕の全文などは、どの設定でも入らない。
// 発行したリンクは、各テストの最後に取り消す。

const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const T = (s: string) => +new Date(s);
const SECRET_TEXTS = ['qa-ref-conv-secret', 'qa-ref-transcript-secret', 'qa-ref-hidden'];
// 既定の設定で、スナップショットのどこにも出てはいけない文字列 (字幕タブの写真の字幕、手入力の滞在の文章、「共有に出さない」セッションの中で録った字幕の要約)。
const PRIVATE_DEFAULT = ['qa-ref-subtitle-secret', '字幕:', 'qa-ref-manual-title', 'qa-ref-manual-text', 'qa-ref-summary-hidden-session', 'qa-ref-hidden-session-title'];
const V1_FIXTURE = 'a2868cd8-d2d4-40fe-b8ce-67dca52df5f6';

const LONG_MEMO = `qa-ref-longmemo ${'あいうえお'.repeat(40)} 末尾-memo-END`;
const LONG_OVERVIEW = `qa-ref-summary ${'基調講演の長い要約。'.repeat(25)} 末尾-summary-END`;

interface SeedOpts { noisePhotos?: number; hostile?: boolean; long?: boolean }

async function seed(page: Page, o: SeedOpts = {}) {
  const longMemo = o.long ? LONG_MEMO : '';
  const longOverview = o.long ? LONG_OVERVIEW : '';
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, noise, hostile, longMemo, longOverview }) => {
    const open = (name: string, upgrade?: (d: IDBDatabase) => void) => new Promise<IDBDatabase>((res, rej) => {
      const q = indexedDB.open(name, ...(upgrade ? [1] : []));
      if (upgrade) q.onupgradeneeded = () => upgrade(q.result);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const photo = await fetch(`data:image/png;base64,${b64}`).then((r) => r.blob());
    const noisy = async (seedN: number) => {
      const c = document.createElement('canvas');
      c.width = 1280; c.height = 960;
      const ctx = c.getContext('2d')!;
      const img = ctx.createImageData(1280, 960);
      let x = seedN * 2654435761 + 1;
      for (let i = 0; i < img.data.length; i += 4) {
        x = (x * 1103515245 + 12345) >>> 0;
        img.data[i] = x >>> 24; img.data[i + 1] = (x >>> 16) & 255; img.data[i + 2] = (x >>> 8) & 255; img.data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
    };
    const main = await open('retranslate');
    await put(main, 'reports', [{ id: 'qa-ref-r1', title: 'qa-ref 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T09:00:00-08:00') }]);
    const entries: unknown[] = [
      { id: 'qa-ref-public', reportId: 'qa-ref-r1', at: t('2026-11-30T10:00:00-08:00'), kind: 'text', text: 'qa-ref-public 同僚に見せてよいメモ' },
      { id: 'qa-ref-hidden', reportId: 'qa-ref-r1', at: t('2026-11-30T11:00:00-08:00'), kind: 'text', text: 'qa-ref-hidden 共有に出さないメモ' },
      { id: 'qa-ref-photo', reportId: 'qa-ref-r1', at: t('2026-11-30T12:00:00-08:00'), kind: 'photo', photo, caption: 'qa-ref-photo 共有する写真' },
    ];
    // A photo taken in the 字幕 tab: saveCaptionPhoto stores `字幕: <the newest subtitle line>` as its caption.
    entries.push({ id: 'qa-ref-cap-photo', reportId: 'qa-ref-r1', at: t('2026-11-30T12:30:00-08:00'), kind: 'photo', photo, caption: '字幕: qa-ref-subtitle-secret the speaker said something under NDA' });
    if (longMemo) entries.push({ id: 'qa-ref-long', reportId: 'qa-ref-r1', at: t('2026-11-30T12:45:00-08:00'), kind: 'text', text: longMemo });
    if (hostile) entries.push({ id: 'qa-ref-xss', reportId: 'qa-ref-r1', at: t('2026-11-30T13:00:00-08:00'), kind: 'text', text: '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>qa-ref-xss' });
    for (let i = 0; i < noise; i++) entries.push({ id: `qa-ref-noise-${i}`, reportId: 'qa-ref-r1', at: t('2026-11-30T14:00:00-08:00') + i * 1000, kind: 'photo', photo: await noisy(i), caption: `qa-ref-noise-${i}` });
    await put(main, 'entries', entries);
    // Private by nature: a conversation, which must never reach a snapshot.
    await put(main, 'convSessions', [{ id: 'qa-ref-conv', startedAt: t('2026-11-30T15:00:00-08:00'), endedAt: t('2026-11-30T15:05:00-08:00'), title: 'qa-ref-conv-secret', langs: ['ja', 'en'], items: [] }]);
    // A session that the owner marks 共有に出さない (below), with a caption run (and its summary) inside it.
    await put(main, 'events', [{ id: 'qa-ref-sess-hid', title: 'qa-ref-hidden-session-title', start: '2026-11-30T18:00:00-08:00', end: '2026-11-30T19:00:00-08:00', venueId: 'venetian', room: 'Room 9', type: 'session', source: 'user' }]);
    await put(main, 'plans', [{ eventId: 'qa-ref-sess-hid', status: 'attended', stampedAt: t('2026-11-30T18:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' }]);
    main.close();
    // Location fixes (coordinates): two stays 1 km apart with a move between, plus a manual "I was here" stay with free text.
    const tl = await open('retranslate-timeline');
    const fixes: unknown[] = [];
    for (let i = 0; i <= 6; i++) fixes.push({ ts: t('2026-11-30T16:00:00-08:00') + i * 5 * 60_000, lat: 36.123456, lng: -115.169876 });
    for (let i = 8; i <= 12; i++) fixes.push({ ts: t('2026-11-30T16:00:00-08:00') + i * 5 * 60_000, lat: 36.1334, lng: -115.1698 });
    await put(tl, 'fixes', fixes);
    await put(tl, 'overrides', [
      { id: 'session:qa-ref-sess-hid', shareHidden: true },
      { id: 'manual:qa-ref-manual', manual: { title: 'qa-ref-manual-title', text: 'qa-ref-manual-text', start: t('2026-11-30T17:05:00-08:00'), end: t('2026-11-30T17:30:00-08:00') } },
    ]);
    tl.close();
    const op = await open('retranslate-oplog', (d) => {
      if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
      if (!d.objectStoreNames.contains('texts')) d.createObjectStore('texts', { keyPath: 'id' });
    });
    const at = t('2026-11-30T08:35:00-08:00');
    const hidAt = t('2026-11-30T18:10:00-08:00');
    await put(op, 'ops', [{ id: 'qa-ref-cap-hid', kind: 'captions', at: hidAt, end: hidAt + 20 * 60_000, updatedAt: hidAt + 20 * 60_000, done: true, v: 1, data: { lines: 1, ar: false, textSaved: true, stability: 'high', photoIds: [] } }, { id: 'qa-ref-cap', kind: 'captions', at, end: at + 60 * 60_000, updatedAt: at + 60 * 60_000, done: true, v: 1, data: { lines: 1, ar: false, textSaved: true, stability: 'high', photoIds: [] } }]);
    await put(op, 'texts', [{
      id: 'qa-ref-cap', at, bytes: 100, lines: [{ at, en: 'qa-ref-transcript-secret full transcript line', ja: 'qa-ref-transcript-secret 日本語' }],
      summary: { overview: longOverview || 'qa-ref-summary 基調講演の要約です。', points: ['qa-ref-point 要点 1'], notes: ['AgentCore'], createdAt: at, model: 'qa', sampled: false },
    }, {
      id: 'qa-ref-cap-hid', at: hidAt, bytes: 100, lines: [{ at: hidAt, en: 'qa-ref-transcript-secret hidden session line', ja: 'x' }],
      summary: { overview: 'qa-ref-summary-hidden-session 共有に出さないセッションの中の要約', points: [], notes: [], createdAt: hidAt, model: 'qa', sampled: false },
    }]);
    op.close();
  }, { b64: png64, noise: o.noisePhotos ?? 0, hostile: !!o.hostile, longMemo, longOverview });
  await page.reload();
  await goTab(page, 'timeline');
}

async function hideHidden(page: Page) {
  await page.getByRole('tab', { name: /^11\/30/ }).click();
  await page.getByTestId('tl-item').filter({ hasText: 'qa-ref-hidden' }).first().click();
  await expect(page.getByTestId('tl-detail')).toBeVisible();
  await page.getByTestId('tl-share-hide').click();
  await page.keyboard.press('Escape');
}

const CAT_NAME: Record<string, string> = { sessions: 'セッション', photos: '写真', memos: 'メモ', summaries: '字幕の要約', places: '滞在・移動 (位置記録から)' };
const cat = (page: Page, k: string) => page.getByTestId('tl-share-sheet').getByRole('switch', { name: CAT_NAME[k], exact: true });

interface PubOpts { title?: string; desc?: string; pass?: string; expiry?: 'none' | '1' | '7' | '30'; off?: string[]; on?: string[] }

async function publish(page: Page, o: PubOpts = {}) {
  const sheet = page.getByTestId('tl-share-sheet');
  if (!(await sheet.isVisible())) await page.getByTestId('tl-share-open').click();
  await expect(sheet).toBeVisible();
  for (const k of o.on ?? []) await cat(page, k).click();
  for (const k of o.off ?? []) await cat(page, k).click();
  if (o.title) await sheet.getByRole('textbox', { name: 'タイトル (任意)' }).fill(o.title);
  if (o.desc) await sheet.getByRole('textbox', { name: '説明 (任意)' }).fill(o.desc);
  if (o.pass) await sheet.getByRole('textbox', { name: /パスコード/ }).fill(o.pass);
  if (o.expiry && o.expiry !== 'none') await sheet.getByRole('radio', { name: `${o.expiry}日` }).click();
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toBeVisible({ timeout: 60_000 });
  const url = (await page.getByTestId('tl-share-new-url').textContent())!.match(/https:\/\/\S+/)![0];
  return { url, id: url.split('#')[1], sheet };
}

async function revokeAll(page: Page) {
  const sheet = page.getByTestId('tl-share-sheet');
  if (!(await sheet.isVisible())) await page.getByTestId('tl-share-open').click();
  while ((await sheet.getByTestId('tl-share-row').count()) > 0) {
    const n = await sheet.getByTestId('tl-share-row').count();
    const row = sheet.getByTestId('tl-share-row').first();
    if (await row.getByTestId('tl-share-delete-expired').count()) await row.getByTestId('tl-share-delete-expired').click();
    else if (await row.getByTestId('tl-share-purge').count()) await row.getByTestId('tl-share-purge').click();
    else {
      await row.getByTestId('tl-share-revoke').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
    }
    await expect(sheet.getByTestId('tl-share-row')).toHaveCount(n - 1);
  }
}

const desktop = async (browser: Browser, w = 1280, h = 800) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: false, hasTouch: false, locale: 'ja-JP' });
  return { ctx, page: await ctx.newPage() };
};

/** The object the viewer actually reads for a v2 share: the uploaded snapshot, fetched through the real API + presigned URL. */
async function snapshotText(request: APIRequestContext, id: string, code?: string) {
  const r = await (await request.get(`/share-api/${id}`, { headers: code ? { 'x-share-code': encodeURIComponent(code) } : {} })).json();
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.v).toBe(2);
  return (await request.get(r.url)).text();
}

test('US244 参照モード: 発行前に「この内容が共有されます」の件数が出て、種類ごとに切り替えられる。「共有に出さない」の項目は数えない', async ({ page }) => {
  await seed(page);
  await hideHidden(page);
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  const pv = sheet.getByTestId('tl-share-preview');
  await expect(pv).toContainText('この内容が共有されます');
  // 既定: メモと滞在・移動はオフ、セッション・写真・字幕の要約はオン。
  await expect(cat(page, 'memos')).not.toBeChecked();
  await expect(cat(page, 'places')).not.toBeChecked();
  await expect(cat(page, 'photos')).toBeChecked();
  await expect(cat(page, 'summaries')).toBeChecked();
  await expect(pv).toContainText('0件のメモ');
  await expect(pv).toContainText('0件の滞在・移動');
  await expect(pv).toContainText('2枚の写真');
  await expect(pv).toContainText('1件の字幕の要約');
  await expect(pv).toContainText('位置情報の軌跡と座標');
  await expect(pv).toContainText('会話の履歴と字幕の全文は、スイッチを入れたときだけ入ります');
  await shot(page, '244-preview');
  await cat(page, 'memos').click();
  await expect(pv).toContainText('1件のメモ');
  await cat(page, 'places').click();
  await expect(pv).not.toContainText('0件の滞在・移動');
  await cat(page, 'photos').click();
  await expect(pv).toContainText('0枚の写真');
  await cat(page, 'summaries').click();
  await expect(pv).toContainText('0件の字幕の要約');
  // 6 文字未満のパスコードは発行できない。
  await sheet.getByRole('textbox', { name: /パスコード/ }).fill('abc');
  await expect(sheet.getByTestId('tl-share-pass-err')).toBeVisible();
  await expect(sheet.getByTestId('tl-share-publish')).toBeDisabled();
});

test('US245 参照モード: 既定値で発行したスナップショットに、会話・座標・文字起こし・「共有に出さない」項目・元データが入らない (S3 の実物を検査)', async ({ page, request }) => {
  await seed(page);
  await hideHidden(page);
  const { id } = await publish(page, { title: 'qa-ref タイトル', desc: 'qa-ref 説明', on: ['memos'] });
  const text = await snapshotText(request, id);
  for (const s of SECRET_TEXTS) expect(text, s).not.toContain(s);
  expect(text).not.toMatch(/"lat"|"lng"|36\.12|115\.16|photoOriginal|handson|askThreads/);
  expect(text).not.toMatch(/"kind":"(conv|cam|ask|captions|translate|voice|announce|report)"/);
  expect(text).toContain('qa-ref-public');
  expect(text).toContain('qa-ref-summary'); // summary only
  expect(text).toContain('"reference"');
  const snap = JSON.parse(text);
  expect(snap.reference.title).toBe('qa-ref タイトル');
  expect(snap.reference.categories).toMatchObject({ sessions: true, photos: true, memos: true, summaries: true, places: false });
  expect(snap.items.some((i: { photo?: string }) => i.photo?.startsWith('data:image/jpeg'))).toBe(true);
  // カテゴリを外すと入らない。
  const second = await publish(page, { off: ['memos', 'photos', 'summaries'] });
  const t2 = await snapshotText(request, second.id);
  expect(t2).not.toContain('qa-ref-public');
  expect(t2).not.toContain('qa-ref-summary');
  expect(t2).not.toContain('data:image');
  await revokeAll(page);
});

test('US246 参照モード: パスコードはサーバーで確かめられ、違うと内容が返らず、続けて間違えると一時的に入力できなくなる', async ({ page, request, browser }) => {
  await seed(page);
  const { id, url } = await publish(page, { pass: 'qa-pass-1234', on: ['memos'] });
  const api = (code?: string) => request.get(`/share-api/${id}`, { headers: code ? { 'x-share-code': encodeURIComponent(code) } : {} }).then((r) => r.json());
  const none = await api();
  expect(none).toMatchObject({ ok: false, error: 'passcode' });
  expect(JSON.stringify(none)).not.toMatch(/url|data/);
  const wrong = await api('wrong-code-0');
  expect(wrong).toMatchObject({ ok: false, error: 'passcode', wrong: true });
  // 画面: パスコードの入力が出て、違うコードはエラー、正しいコードで開く。
  const v = await desktop(browser);
  await v.page.goto(url);
  await expect(v.page.getByTestId('share-gate')).toBeVisible();
  await expect(v.page.getByText('qa-ref-public')).toHaveCount(0);
  await v.page.getByLabel('パスコード', { exact: true }).fill('wrong-code-1');
  await v.page.getByTestId('share-pass-submit').click();
  await expect(v.page.getByTestId('share-pass-error')).toBeVisible();
  await v.page.getByLabel('パスコード', { exact: true }).fill('qa-pass-1234');
  await v.page.getByTestId('share-pass-submit').click();
  await expect(v.page.getByText('qa-ref-public')).toBeVisible();
  // ロックアウト: 失敗が続くと、正しいコードでも一時的に拒否される。
  for (let i = 0; i < 5; i++) await api(`wrong-guess-${i}`);
  expect(await api('qa-pass-1234')).toMatchObject({ ok: false, error: 'locked' });
  await v.ctx.close();
  await revokeAll(page);
});

test('US247 参照モード: 公開期限・閲覧回数・最終閲覧がオーナーの一覧に出て、取り消すと見られなくなる', async ({ page, browser, request }) => {
  await seed(page);
  const { id, url, sheet } = await publish(page, { expiry: '7', on: ['memos'] });
  const row = sheet.getByTestId('tl-share-row').first();
  await expect(row).toContainText('パスコードなし');
  await expect(row).toContainText(/期限: \d/);
  await expect(row).toContainText('閲覧 0 回');
  const v = await desktop(browser);
  await v.page.goto(url);
  await expect(v.page.getByText('qa-ref-public')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.getByTestId('tl-share-open').click();
  await expect(page.getByTestId('tl-share-row').first()).toContainText('閲覧 1 回');
  await expect(page.getByTestId('tl-share-row').first()).toContainText('最終');
  await revokeAll(page);
  await v.page.reload();
  await expect(v.page.getByText('この共有は取り消されています')).toBeVisible();
  expect(await (await request.get(`/share-api/${id}`)).json()).toMatchObject({ ok: false, error: 'revoked' });
  await v.ctx.close();
});

for (const vp of [{ name: '1280x800', w: 1280, h: 800, pc: true }, { name: '1920x1080', w: 1920, h: 1080, pc: true }, { name: '412x915', w: 412, h: 915, pc: false }]) {
  test(`US248 参照モード: 閲覧画面 (${vp.name}) で、公開日・日の切り替え・種類の絞り込み・検索・写真の拡大が使える`, async ({ page, browser, request }) => {
    await seed(page, { hostile: true });
    await hideHidden(page);
    const { url, id } = await publish(page, { title: 'qa-ref 参照ビュー', desc: 'qa-ref 説明文', on: ['memos'] });
    const v = vp.pc ? await desktop(browser, vp.w, vp.h) : { ctx: await browser.newContext({ viewport: { width: vp.w, height: vp.h }, locale: 'ja-JP' }), page: null as unknown as Page };
    if (!vp.pc) v.page = await v.ctx.newPage();
    const p = v.page;
    await p.goto(url);
    await expect(p.getByRole('heading', { level: 1, name: 'qa-ref 参照ビュー' })).toBeVisible();
    await expect(p.getByTestId('share-snapshot-note')).toContainText('読み取り専用のスナップショットです。公開日:');
    await expect(p.getByText('qa-ref-public')).toBeVisible();
    await expect(p.getByText('qa-ref-hidden')).toHaveCount(0);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // 日の切り替えが PC では左のナビ (縦)、狭い画面では横並び。
    const nav = await p.getByTestId('share-days').boundingBox();
    if (vp.pc) expect(nav!.width).toBeLessThan(300); else expect(nav!.width).toBeGreaterThan(300);
    // 敵対的な文字は文字として出るだけで実行されない。
    await expect(p.getByText('qa-ref-xss')).toBeVisible();
    expect(await p.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(await p.locator('img[src="x"]').count()).toBe(0);
    // 字幕の要約は要約だけ。
    await expect(p.getByTestId('share-summary')).toContainText('qa-ref-summary');
    await expect(p.getByText('qa-ref-transcript-secret')).toHaveCount(0);
    // 絞り込みと検索。
    await p.getByTestId('share-filter-memo').click();
    await expect(p.getByTestId('share-item').first()).toHaveAttribute('data-kind', 'memo');
    await p.getByTestId('share-filter-all').click();
    await p.getByRole('searchbox', { name: '検索' }).fill('qa-ref-public');
    await expect(p.getByTestId('share-item')).toHaveCount(1);
    await p.getByRole('searchbox', { name: '検索' }).fill('');
    // 写真の拡大: Escape で閉じ、矢印で動き、フォーカスが戻る。
    const thumb = p.getByTestId('share-thumb').first();
    await thumb.focus();
    await p.keyboard.press('Enter');
    const lb = p.getByTestId('share-lightbox');
    await expect(lb).toBeVisible();
    await expect(lb.locator('img')).toHaveAttribute('alt', /qa-ref-photo/);
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    expect(await p.evaluate(() => !!document.activeElement?.closest('[data-testid="share-lightbox"]'))).toBe(true);
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('Escape');
    await expect(lb).toHaveCount(0);
    expect(await p.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('share-thumb');
    await shot(p, `248-viewer-${vp.name}`);
    if (vp.name === '1280x800') {
      // 印刷: コントロールが消え、PDF にできる。
      await p.emulateMedia({ media: 'print' });
      await expect(p.getByTestId('share-days')).toBeHidden();
      await expect(p.getByRole('searchbox', { name: '検索' })).toBeHidden();
      const pdf = await p.pdf({ format: 'A4' });
      expect(pdf.length).toBeGreaterThan(5_000);
      await p.emulateMedia({ media: 'screen' });
      // ヘッダー: API は no-store と noindex、ビューアは noindex と no-referrer のメタ。
      const api = await request.get(`/share-api/${id}`);
      expect(api.headers()['cache-control']).toContain('no-store');
      expect(api.headers()['x-robots-tag']).toContain('noindex');
      expect(api.headers()['referrer-policy']).toBe('no-referrer');
      expect(await p.locator('meta[name="robots"]').getAttribute('content')).toContain('noindex');
      expect(await p.locator('meta[name="referrer"]').getAttribute('content')).toBe('no-referrer');
      const csp = await p.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("default-src 'none'");
      expect(csp).not.toMatch(/https?:\/\/(?!\*\.s3\.us-west-2)/);
      const cspErrors: string[] = [];
      p.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text()); });
      // 外部のリソースを読んでいない。
      const origin = new URL(url).origin;
      const ext: string[] = [];
      p.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== origin && !u.hostname.endsWith('.amazonaws.com') && u.protocol.startsWith('http')) ext.push(r.url()); });
      await p.reload();
      await expect(p.getByText('qa-ref-public')).toBeVisible();
      await expect(p.getByTestId('share-thumb').first()).toBeVisible();
      expect(ext).toEqual([]);
      expect(cspErrors).toEqual([]);
    }
    await v.ctx.close();
    await revokeAll(page);
  });
}

test('US249 参照モード: 6 MB を超えるスナップショットも閲覧画面で開ける', async ({ page, request, browser }) => {
  test.setTimeout(240_000);
  await seed(page, { noisePhotos: 12 });
  const { id, url } = await publish(page);
  const text = await snapshotText(request, id);
  expect(text.length).toBeGreaterThan(6 * 1024 * 1024);
  const v = await desktop(browser, 1920, 1080);
  await v.page.goto(url);
  await expect(v.page.getByTestId('share-thumb')).toHaveCount(14, { timeout: 60_000 });
  await v.ctx.close();
  await revokeAll(page);
});

test('US250 参照モード: これまでの共有 (v1) のリンクは、今までどおり開ける', async ({ browser, request }) => {
  const r = await (await request.get(`/share-api/${V1_FIXTURE}`)).json();
  test.skip(!r.ok, 'v1 fixture has been removed');
  expect(r.data).toBeDefined();
  expect(r.url).toBeUndefined();
  const v = await desktop(browser);
  await v.page.goto(`/share/#${V1_FIXTURE}`);
  await expect(v.page.getByRole('heading', { level: 1, name: '共有されたタイムライン' })).toBeVisible();
  // v1 の閲覧画面は、v2 の見出し (公開日の表示) を出さず、これまでの説明文のまま。
  await expect(v.page.getByText('ここでは何も変更できません')).toBeVisible();
  await expect(v.page.getByTestId('share-snapshot-note')).toHaveCount(0);
  // このフィクスチャの項目は 2025-12-05 付けで、旧ビューアと同じく会期の日のタブには出ない (日の一覧は会期と前後の移動日だけ)。
  expect(r.data.items.map((i: { title: string }) => i.title)).toContain('old-format fixture memo');
  await v.ctx.close();
});

/** Moves a share's server-side expiry into the past (the shortest choice in the app is 1 day). Names come from the app's config.json. */
async function backdateExpiry(request: APIRequestContext, id: string) {
  const cfg = await (await request.get('/config.json')).json();
  const aws = (...a: string[]) => execFileSync('aws', [...a, '--region', cfg.region ?? 'us-west-2', '--output', 'json'], { encoding: 'utf8' });
  const q = JSON.parse(aws('dynamodb', 'query', '--table-name', cfg.shareTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } })));
  const rec = q.Items[0];
  expect(rec.expiresAt?.N, 'the share has a server-side expiry').toBeTruthy();
  aws('dynamodb', 'update-item', '--table-name', cfg.shareTable, '--key', JSON.stringify({ pk: rec.pk, sk: rec.sk }), '--update-expression', 'SET expiresAt = :t', '--expression-attribute-values', JSON.stringify({ ':t': { N: String(Date.now() - 60_000) } }));
}

test('US251 参照モード: 公開期限を過ぎた共有は、サーバーが内容を返さず、閲覧画面に「期限が過ぎています」と出る', async ({ page, request, browser }) => {
  await seed(page);
  const { id, url } = await publish(page, { expiry: '1' });
  await snapshotText(request, id);
  await backdateExpiry(request, id);
  const r = await (await request.get(`/share-api/${id}`)).json();
  expect(r).toMatchObject({ ok: false, error: 'expired' });
  expect(JSON.stringify(r)).not.toMatch(/url|data/);
  const v = await desktop(browser);
  await v.page.goto(url);
  await expect(v.page.getByText('この共有の公開期限が過ぎています')).toBeVisible();
  await expect(v.page.getByText('qa-ref-public')).toHaveCount(0);
  await v.ctx.close();
  // オーナーの一覧: 「期限切れ」と表示され、保存内容の削除ボタンがある。削除すると保存されていた内容も消える。
  await page.keyboard.press('Escape');
  await page.getByTestId('tl-share-open').click();
  const row = page.getByTestId('tl-share-row').first();
  await expect(row).toContainText('期限切れ');
  await expect(row.getByTestId('tl-share-revoke')).toHaveCount(0);
  await row.getByTestId('tl-share-delete-expired').click();
  await expect(page.getByTestId('tl-share-row')).toHaveCount(0);
  expect(await (await request.get(`/share-api/${id}`)).json()).toMatchObject({ ok: false, error: 'not_found' });
  await revokeAll(page);
});

/** Reads failCount / failSince of a share record straight from DynamoDB (the test user has AWS credentials; names come from config.json). */
async function attemptState(request: APIRequestContext, id: string): Promise<{ failCount: number; failSince?: number }> {
  const cfg = await (await request.get('/config.json')).json();
  const out = JSON.parse(execFileSync('aws', ['dynamodb', 'query', '--table-name', cfg.shareTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } }), '--region', cfg.region ?? 'us-west-2', '--output', 'json'], { encoding: 'utf8' }));
  const r = out.Items[0];
  return { failCount: Number(r.failCount?.N ?? 0), failSince: r.failSince ? Number(r.failSince.N) : undefined };
}

test('US252 参照モード: 既定ではメモと滞在・移動が入らず、字幕タブの写真の字幕・手入力の滞在の文章・「共有に出さない」セッション内の要約が S3 の実物のどこにも無い', async ({ page, request }) => {
  await seed(page);
  await hideHidden(page);
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  await expect(cat(page, 'memos')).not.toBeChecked();
  await expect(cat(page, 'places')).not.toBeChecked();
  await expect(sheet.getByText('滞在・移動 (位置記録から)')).toBeVisible();
  // 発行前の一覧: 実際の項目が、日ごとに、題名・時刻・写真のサムネイルつきで並ぶ。字幕の文は出ない。
  const list = sheet.getByTestId('tl-share-items');
  await expect(list.getByTestId('tl-share-item').filter({ hasText: 'qa-ref-photo' })).toHaveCount(1);
  await expect(list.locator('img.share-pv-thumb')).toHaveCount(2);
  await expect(list).not.toContainText('qa-ref-subtitle-secret');
  await expect(list.getByTestId('tl-share-item').filter({ hasText: '写真' }).first()).toBeVisible();
  await expect(list).not.toContainText('qa-ref-public');
  await expect(list).not.toContainText('qa-ref-manual');
  await expect(list).toContainText('共有しません'); // the shareHidden session is listed as excluded
  await shot(page, '252-preview-items');
  // 一覧で「共有に出さない」にした項目は、発行に入らない。
  const photoRow = list.getByTestId('tl-share-item').filter({ hasText: 'qa-ref-photo' });
  await photoRow.getByTestId('tl-share-item-toggle').click();
  await expect(photoRow).toHaveAttribute('data-excluded', '1');
  const { id } = await publish(page);
  const text = await snapshotText(request, id);
  for (const s of [...PRIVATE_DEFAULT, ...SECRET_TEXTS, 'qa-ref-public', 'qa-ref-photo']) expect(text, s).not.toContain(s);
  expect(text).not.toMatch(/"kind":"(stay|move)"|"location"|"lat"|"lng"|36\.12|115\.16/);
  const snap = JSON.parse(text);
  // 字幕タブの写真は「写真」という題名で、写真と時刻だけ。
  const capPhoto = snap.items.find((i: { id: string }) => i.id === 'entry:qa-ref-cap-photo');
  expect(capPhoto).toMatchObject({ kind: 'photo', title: '写真' });
  expect(capPhoto.text).toBeUndefined();
  expect(capPhoto.photo).toMatch(/^data:image\/jpeg/);
  expect(snap.reference.summaries.map((x: { overview: string }) => x.overview).join()).toContain('qa-ref-summary 基調講演');
  expect(snap.reference.summaries.map((x: { overview: string }) => x.overview).join()).not.toContain('hidden-session');
  // すべてオンにしても、字幕の文・「共有に出さない」セッションとその中の要約は入らない。手入力の滞在の文章は、滞在・移動をオンにしたときだけ入る。
  const all = await publish(page, { on: ['memos', 'places'] });
  const t2 = await snapshotText(request, all.id);
  for (const s of ['qa-ref-subtitle-secret', '字幕:', 'qa-ref-summary-hidden-session', 'qa-ref-hidden-session-title', 'qa-ref-conv-secret', 'qa-ref-transcript-secret']) expect(t2, s).not.toContain(s);
  expect(t2).toContain('qa-ref-manual-text');
  expect(t2).toMatch(/"kind":"stay"/);
  expect(t2).toMatch(/"kind":"move"/);
  expect(t2).not.toMatch(/"lat"|"lng"|36\.12|115\.16/);
  await revokeAll(page);
});

test('US253 参照モード: 取り消すと内容が消え、取り消し前に受け取った署名付き URL も読めなくなる (S3 の削除が成功した場合)', async ({ page, request }) => {
  await seed(page);
  const { id } = await publish(page, { on: ['memos'] });
  const before = await (await request.get(`/share-api/${id}`)).json();
  expect(before.ok).toBe(true);
  expect((await request.get(before.url)).status()).toBe(200);
  await revokeAll(page);
  // 新しい URL は出ない。
  expect(await (await request.get(`/share-api/${id}`)).json()).toMatchObject({ ok: false, error: 'revoked' });
  // 古い署名付き URL (発行から 300 秒以内): 内容の実物ごと削除されているので、期限前でも読めない。
  // 削除に失敗した場合だけ、この URL は最長 300 秒読める (REFERENCE_MODE.md)。ここでは失敗を作れないので、成功時の挙動を確かめる。
  expect((await request.get(before.url)).status()).not.toBe(200);
});

test('US254 参照モード: 同時に間違えても失敗は 5 回までしか数えず、ロックされる。成功しても失敗の残り回数は戻らない', async ({ page, request }) => {
  test.setTimeout(180_000);
  await seed(page);
  const { id } = await publish(page, { pass: 'qa-pass-1234' });
  const call = async (code: string) => {
    const r = await request.get(`/share-api/${id}`, { headers: { 'x-share-code': encodeURIComponent(code) } });
    try { return await r.json(); } catch { return { ok: false, error: `http-${r.status()}` }; }
  };
  // 12 本の間違いを同時に送る。
  const res = await Promise.all(Array.from({ length: 12 }, (_, i) => call(`wrong-parallel-${i}`)));
  // Every answer is a refusal: wrong, locked, or Lambda throttling (reserved concurrency 10). Never content.
  expect(res.filter((r) => r.ok !== false && r.Reason !== 'ReservedFunctionConcurrentInvocationLimitExceeded'), JSON.stringify(res)).toEqual([]);
  expect(res.some((r) => r.ok === true || r.url)).toBe(false);
  for (const r of res.filter((x) => x.error === 'locked')) expect(r.retryAfterSec).toBeGreaterThan(60);
  expect(res.filter((r) => r.wrong === true).length).toBeLessThanOrEqual(5);
  const st = await attemptState(request, id);
  expect(st.failCount).toBe(5);
  expect(st.failSince).toBeTruthy();
  // ロック中は、正しいコードでも内容は出ず、返るのは「ロック」だけ (どのコードが近いかは分からない)。
  const locked = await call('qa-pass-1234');
  expect(locked).toMatchObject({ ok: false, error: 'locked' });
  expect(JSON.stringify(locked)).not.toMatch(/failCount|failSince|passHash|url/);
  expect((await attemptState(request, id)).failCount).toBe(5);
  await revokeAll(page);

  // 成功しても失敗の回数は戻らない: 2 回間違える → 成功 → あと 3 回間違えると、もう次は正しくてもロック。
  const second = await publish(page, { pass: 'qa-pass-5678' });
  const call2 = async (code: string) => (await (await request.get(`/share-api/${second.id}`, { headers: { 'x-share-code': encodeURIComponent(code) } })).json());
  expect(await call2('wrong-a')).toMatchObject({ wrong: true });
  expect(await call2('wrong-b')).toMatchObject({ wrong: true });
  expect(await call2('qa-pass-5678')).toMatchObject({ ok: true, v: 2 });
  expect((await attemptState(request, second.id)).failCount).toBe(2);
  for (const c of ['wrong-c', 'wrong-d', 'wrong-e']) expect(await call2(c)).toMatchObject({ error: 'passcode', wrong: true });
  expect(await call2('qa-pass-5678')).toMatchObject({ ok: false, error: 'locked' });
  await revokeAll(page);
});

test('US255 参照モード: 発行前の一覧は、長いメモと長い要約の全文を、発行されるスナップショットと同じ文字列で見せる。「共有に出さない」セッション内の要約は除外と表示される', async ({ page, request }) => {
  await seed(page, { long: true });
  await hideHidden(page);
  await page.getByTestId('tl-share-open').click();
  const sheet = page.getByTestId('tl-share-sheet');
  await cat(page, 'memos').click();
  const list = sheet.getByTestId('tl-share-items');
  const memoRow = list.getByTestId('tl-share-item').filter({ hasText: 'qa-ref-longmemo' });
  const sumRow = list.getByTestId('tl-share-item').filter({ hasText: 'qa-ref-summary 基調講演' });
  await expect(memoRow.getByTestId('tl-share-item-expand')).toHaveText('全文を表示');
  await memoRow.getByTestId('tl-share-item-expand').click();
  await expect(memoRow.getByTestId('tl-share-item-expand')).toHaveText('折りたたむ');
  const previewMemo = (await memoRow.getByTestId('tl-share-item-body').textContent())!;
  const previewOverview = (await sumRow.getByTestId('tl-share-item-overview').textContent())!;
  const previewPoints = await sumRow.getByTestId('tl-share-item-point').allTextContents();
  const previewNotes = await sumRow.getByTestId('tl-share-item-note').allTextContents();
  expect(previewMemo).toContain('末尾-memo-END');
  expect(previewOverview).toContain('末尾-summary-END');
  // 「共有に出さない」セッションの中の要約は、一覧に出るが除外と表示される。
  const hidSum = list.getByTestId('tl-share-item').filter({ hasText: 'qa-ref-summary-hidden-session' });
  await expect(hidSum).toHaveAttribute('data-excluded', '1');
  await expect(hidSum).toContainText('共有しません');
  const { id } = await publish(page);
  const snap = JSON.parse(await snapshotText(request, id));
  const memo = snap.items.find((i: { id: string }) => i.id === 'entry:qa-ref-long');
  expect(previewMemo).toBe(memo.text);
  expect(previewMemo).toBe(LONG_MEMO);
  const summary = snap.reference.summaries.find((x: { id: string }) => x.id.includes('qa-ref-cap') && !x.id.includes('hid'));
  expect(previewOverview).toBe(summary.overview);
  expect(previewOverview).toBe(LONG_OVERVIEW);
  expect(previewPoints).toEqual(summary.points);
  expect(previewNotes).toEqual(summary.notes);
  expect(JSON.stringify(snap)).not.toContain('qa-ref-summary-hidden-session');
  await revokeAll(page);
});
