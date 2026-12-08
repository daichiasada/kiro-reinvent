import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// AI 用 Markdown の共有リンク: 発行した共有を GET /share-api/<id>/md で、認証なしのふつうの HTTP クライアントが読める。
// 既定では会話の履歴・字幕の全文・メモ・座標は入らない。履歴と字幕の全文は、警告と確認のチェックのあとだけ入る。
// 作った共有は、各テストの中で取り消すか、最後に afterAll が S3 と DynamoDB から消す。

const BASE = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const png64 = readFileSync(path.join(import.meta.dirname, '../media/menu.png')).toString('base64');
const T = (s: string) => +new Date(s);
const created: string[] = [];

const aws = (...a: string[]) => execFileSync('aws', [...a, '--region', 'us-west-2'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let cfgCache: { shareBucket: string; shareTable: string } | undefined;
const cfg = async () => (cfgCache ??= await (await fetch(`${BASE}/config.json`)).json());
const s3Md = async (id: string) => aws('s3', 'cp', `s3://${(await cfg()).shareBucket}/share/${id}.md`, '-');
const s3Exists = async (id: string, ext: 'md' | 'json') => {
  try { aws('s3api', 'head-object', '--bucket', (await cfg()).shareBucket, '--key', `share/${id}.${ext}`); return true; } catch { return false; }
};
const mdUrl = (id: string) => `${BASE}/share-api/${id}/md`;
/** A plain HTTP client: no cookies, no credentials. */
const getMd = async (id: string) => {
  const r = await fetch(mdUrl(id), { redirect: 'manual' });
  return { status: r.status, headers: r.headers, text: await r.text() };
};
const ddbRecord = async (id: string) => {
  const q = JSON.parse(aws('dynamodb', 'query', '--table-name', (await cfg()).shareTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } }), '--output', 'json'));
  return q.Items[0] as { pk: { S: string }; sk: { S: string }; hasMd?: { BOOL: boolean } } | undefined;
};
async function backdateExpiry(id: string) {
  const rec = (await ddbRecord(id))!;
  aws('dynamodb', 'update-item', '--table-name', (await cfg()).shareTable, '--key', JSON.stringify({ pk: rec.pk, sk: rec.sk }), '--update-expression', 'SET expiresAt = :t', '--expression-attribute-values', JSON.stringify({ ':t': { N: String(Date.now() - 60_000) } }), '--output', 'json');
}

test.afterAll(async () => {
  for (const id of created) {
    try {
      const rec = await ddbRecord(id);
      const b = (await cfg()).shareBucket;
      for (const ext of ['md', 'json']) aws('s3api', 'delete-object', '--bucket', b, '--key', `share/${id}.${ext}`, '--output', 'json');
      if (rec) aws('dynamodb', 'delete-item', '--table-name', (await cfg()).shareTable, '--key', JSON.stringify({ pk: rec.pk, sk: rec.sk }));
    } catch (e) { console.log('cleanup failed', id, String(e)); }
  }
});

interface SeedOpts { hostile?: boolean; extraPrivate?: boolean }

async function seed(page: Page, o: SeedOpts = {}) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async ({ b64, hostile }) => {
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
    const main = await open('retranslate');
    await put(main, 'reports', [{ id: 'qa-aimd-r1', title: 'qa-aimd 出張メモ', createdAt: t('2026-11-30T09:00:00-08:00'), updatedAt: t('2026-11-30T09:00:00-08:00') }]);
    const entries: unknown[] = [
      { id: 'qa-aimd-memo', reportId: 'qa-aimd-r1', at: t('2026-11-30T10:00:00-08:00'), kind: 'text', text: 'qa-aimd-memo Bedrock AgentCore のデモが良かった。来週チームに共有する。' },
      { id: 'qa-aimd-photo', reportId: 'qa-aimd-r1', at: t('2026-11-30T12:00:00-08:00'), kind: 'photo', photo, caption: 'qa-aimd-photo 展示ブースの写真' },
      { id: 'qa-aimd-cap-photo', reportId: 'qa-aimd-r1', at: t('2026-11-30T12:30:00-08:00'), kind: 'photo', photo, caption: '字幕: qa-aimd-subtitle-secret speaker under NDA' },
    ];
    if (hostile) {
      entries.push({
        id: 'qa-aimd-hostile', reportId: 'qa-aimd-r1', at: t('2026-11-30T13:00:00-08:00'), kind: 'text',
        text: 'qa-aimd-host1 [click](http://evil.example/x) ![img](http://evil.example/p.png)\n<script>alert(1)</script> <img src=x onerror=1>\n# qa-aimd-heading\n## qa-aimd-heading2\n```js\nevil()\n```\n---\nwww.evil.example and https://evil.example/auto',
      });
    }
    await put(main, 'entries', entries);
    await put(main, 'convSessions', [{
      id: 'qa-aimd-conv', startedAt: t('2026-11-30T15:00:00-08:00'), endedAt: t('2026-11-30T15:05:00-08:00'), title: 'qa-aimd-conv-title', langs: ['ja', 'en'],
      items: [{ id: 'qa-aimd-conv-1', at: t('2026-11-30T15:00:30-08:00'), lang: 'en', original: 'qa-aimd-conv-line Which sessions do you recommend?', translated: 'おすすめのセッションはどれですか?' }],
    }]);
    await put(main, 'events', [{ id: 'qa-aimd-sess', title: 'qa-aimd-session-title Building agents with Amazon Bedrock AgentCore', start: '2026-11-30T09:00:00-08:00', end: '2026-11-30T10:00:00-08:00', venueId: 'venetian', room: 'Room 9', type: 'session', source: 'user' }]);
    await put(main, 'plans', [{ eventId: 'qa-aimd-sess', status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' }]);
    main.close();
    const tl = await open('retranslate-timeline');
    const fixes: unknown[] = [];
    for (let i = 0; i <= 6; i++) fixes.push({ ts: t('2026-11-30T16:00:00-08:00') + i * 5 * 60_000, lat: 36.123456, lng: -115.169876 });
    await put(tl, 'fixes', fixes);
    tl.close();
    const op = await open('retranslate-oplog', (d) => {
      if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'id' }).createIndex('at', 'at');
      if (!d.objectStoreNames.contains('texts')) d.createObjectStore('texts', { keyPath: 'id' });
    });
    const at = t('2026-11-30T09:05:00-08:00');
    await put(op, 'ops', [{ id: 'qa-aimd-cap', kind: 'captions', at, end: at + 50 * 60_000, updatedAt: at + 50 * 60_000, done: true, v: 1, data: { lines: 2, ar: false, textSaved: true, stability: 'high', photoIds: [] } }]);
    await put(op, 'texts', [{
      id: 'qa-aimd-cap', at, bytes: 100,
      lines: [{ at, en: 'qa-aimd-transcript-secret Welcome to the agent session', ja: 'qa-aimd-transcript-secret エージェントのセッションへようこそ' }, { at: at + 60_000, en: 'Today we build agents', ja: '今日はエージェントを作ります' }],
      summary: { overview: 'qa-aimd-summary AgentCore でエージェントを本番運用する方法の要約です。', points: ['qa-aimd-point メモリとゲートウェイ'], notes: ['AgentCore'], createdAt: at, model: 'qa', sampled: false },
    }]);
    op.close();
  }, { b64: png64, hostile: !!o.hostile });
  await page.reload();
  await goTab(page, 'timeline');
}

const CAT: Record<string, string> = { sessions: 'セッション', photos: '写真', memos: 'メモ', summaries: '字幕の要約', history: '会話の履歴 (文章のみ。相手の発言を含む)', captionText: '字幕の全文 (英語と日本語)' };
const cat = (page: Page, k: string) => page.getByTestId('tl-share-sheet').getByRole('switch', { name: CAT[k], exact: true });
const WARN = 'このリンクを知っている人は誰でも読めます';

interface Pub { md?: boolean; on?: string[]; off?: string[]; pass?: string; expiry?: '1' | '7' | '30'; confirm?: boolean }

async function openSheet(page: Page) {
  const sheet = page.getByTestId('tl-share-sheet');
  if (!(await sheet.isVisible())) await page.getByTestId('tl-share-open').click();
  await expect(sheet).toBeVisible();
  return sheet;
}

async function publish(page: Page, o: Pub = {}) {
  const sheet = await openSheet(page);
  for (const k of o.on ?? []) await cat(page, k).click();
  for (const k of o.off ?? []) await cat(page, k).click();
  if (o.pass) await sheet.getByRole('textbox', { name: /パスコード/ }).fill(o.pass);
  if (o.md) await sheet.getByRole('switch', { name: 'AI用 (Markdown) のリンクも作る' }).click();
  if (o.expiry) await sheet.getByRole('radio', { name: `${o.expiry}日` }).click();
  if (o.confirm) await sheet.getByRole('checkbox', { name: /内容を確認しました/ }).check();
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toBeVisible({ timeout: 60_000 });
  const url = (await page.getByTestId('tl-share-new-url').textContent())!.match(/https:\/\/\S+/)![0];
  const id = url.split('#')[1];
  created.push(id);
  return { url, id, sheet };
}

async function revokeAll(page: Page) {
  const sheet = await openSheet(page);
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

const noOverflow = (page: Page) => page.evaluate(() => {
  const s = document.querySelector('[data-testid="tl-share-sheet"]') as HTMLElement;
  const wide = [...s.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('[data-testid="tl-share-items"]')).slice(0, 5).map((e) => `${e.tagName}.${e.className}`);
  return { doc: document.documentElement.scrollWidth <= window.innerWidth, sheet: s.scrollWidth <= s.clientWidth + 1, wide };
});

const MD_MSG_HEAD = '# この共有は読めません';

test('US263 AI 用 Markdown: 既定で発行すると、認証なしの HTTP クライアントが Markdown を読め、ヘッダーと構造が正しく、会話・字幕の全文・メモ・座標は入らない (S3 の実物も検査)', async ({ page }) => {
  await seed(page);
  const { id } = await publish(page, { md: true });
  const r = await getMd(id);
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  expect(r.headers.get('x-robots-tag')).toContain('noindex');
  expect(r.headers.get('cache-control')).toContain('no-store');
  expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  expect(r.headers.get('content-disposition') ?? '').not.toContain('attachment');
  const text = r.text;
  expect(text.startsWith('---\nschema: "retranslate-share-markdown"\n')).toBe(true);
  expect(text).toMatch(/^# /m);
  expect(text).toMatch(/^## 2026-11-30 /m);
  expect(text).toContain('### セッション');
  expect(text).toContain('qa-aimd-session-title');
  expect(text).toContain('### 字幕の要約');
  expect(text).toContain('qa-aimd-summary');
  expect(text).toContain('qa-aimd-point');
  expect(text).toContain('### 写真');
  expect(text).toContain('qa-aimd-photo');
  expect(text).toContain('読み取り専用のスナップショット');
  // 既定で入ってはいけないもの。
  const PRIVATE = ['qa-aimd-conv', 'qa-aimd-transcript-secret', 'Welcome to the agent session', 'qa-aimd-subtitle-secret', '字幕:', 'qa-aimd-memo', 'Bedrock AgentCore のデモ', '36.12', '115.16', 'data:image', '### メモ', '### 会話の履歴', '### 字幕の全文', '### 滞在'];
  for (const s of PRIVATE) expect(text, s).not.toContain(s);
  // S3 の実物も同じ。
  const s3 = await s3Md(id);
  expect(s3).toBe(text);
  for (const s of PRIVATE) expect(s3, s).not.toContain(s);
  expect(text).not.toMatch(/^\s*$\n^\s*$\n^\s*$/m);
  // 一覧に AI 用の URL が出る。
  const sheet = await openSheet(page);
  await expect(sheet.getByTestId('tl-share-md-url').first()).toContainText(`/share-api/${id}/md`);
  await expect(sheet.getByTestId('tl-share-copy-md').first()).toBeVisible();
  // 7 日の期限が既定になる。
  await expect(sheet.getByRole('radio', { name: '7日' })).toBeChecked();
  // HEAD も 200 で本文なし。
  const h = await fetch(mdUrl(id), { method: 'HEAD' });
  expect(h.status).toBe(200);
  await revokeAll(page);
});

test('US264 AI 用 Markdown: 会話の履歴と字幕の全文は、警告と確認のチェックのあとだけ発行でき、その文章が Markdown に入る', async ({ page }) => {
  await seed(page);
  const sheet = await openSheet(page);
  await expect(sheet.getByText(WARN)).toHaveCount(0);
  await cat(page, 'history').click();
  await expect(sheet.getByText(WARN).first()).toBeVisible();
  await expect(sheet.getByTestId('tl-share-publish')).toBeDisabled();
  const check = sheet.getByRole('checkbox', { name: /内容を確認しました/ });
  await expect(check).not.toBeChecked();
  await cat(page, 'captionText').click();
  await expect(sheet.getByTestId('tl-share-publish')).toBeDisabled();
  await check.check();
  await expect(sheet.getByTestId('tl-share-publish')).toBeEnabled();
  // 確認したあとに、両方を外すと警告も消え、またオンにすると確認は求め直す。
  await cat(page, 'history').click();
  await cat(page, 'captionText').click();
  await expect(sheet.getByText(WARN)).toHaveCount(0);
  await cat(page, 'history').click();
  await expect(sheet.getByTestId('tl-share-publish')).toBeDisabled();
  await cat(page, 'captionText').click();
  await sheet.getByRole('checkbox', { name: /内容を確認しました/ }).check();
  await shot(page, '264-extra-warning');
  const { id } = await publish(page, { md: true });
  const { text } = await getMd(id);
  expect(text).toContain('### 会話の履歴');
  expect(text).toContain('qa-aimd-conv-title');
  expect(text).toContain('qa-aimd-conv-line');
  expect(text).toContain('おすすめのセッションはどれですか');
  expect(text).toContain('### 字幕の全文');
  expect(text).toContain('qa-aimd-transcript-secret');
  expect(text).toContain('エージェントのセッションへようこそ');
  expect(text).not.toContain('qa-aimd-subtitle-secret');
  expect(text).not.toContain('36.12');
  expect(await s3Md(id)).toBe(text);
  await revokeAll(page);
});

test('US265 AI 用 Markdown: メモの Markdown のリンク・画像・HTML・見出し・コードフェンスは、配信される Markdown でも文字として escape される', async ({ page }) => {
  await seed(page, { hostile: true });
  const { id } = await publish(page, { md: true, on: ['memos'] });
  const { text, headers } = await getMd(id);
  expect(headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  expect(text).toContain('qa-aimd-host1');
  expect(text).not.toMatch(/(?<!\\)\[click\]/);
  expect(text).not.toMatch(/(?<!\\)!\[/);
  expect(text).not.toMatch(/(?<!\\)<(script|img)/i);
  expect(text).not.toMatch(/https?:\/\/evil/);
  expect(text).not.toMatch(/(?<![\\.])www\.evil/);
  expect(text).not.toMatch(/^\s*(?:>\s*)?```/m);
  expect(text).not.toMatch(/^\s*(?:>\s*)*#{1,6}\s+qa-aimd-heading/m);
  // 文書の見出し (行頭の #) は、アプリが作ったものだけ。
  const heads = text.split('\n').filter((l) => /^#{1,6} /.test(l));
  expect(heads.some((h) => h.includes('qa-aimd-heading'))).toBe(false);
  // 先頭の front matter の区切り (---) は 2 行だけ。メモの --- は引用の中で escape される。
  expect(text.split('\n').filter((l) => l === '---').length).toBe(2);
  // 文字としては残っている (消されてはいない)。
  expect(text).toContain('evil');
  expect(text).toContain('script');
  expect(await s3Md(id)).toBe(text);
  await revokeAll(page);
});

test('US266 AI 用 Markdown: 取り消した共有と期限切れの共有は、HTTP 200 で理由を Markdown で返し、中身は返さない', async ({ page }) => {
  await seed(page);
  const a = await publish(page, { md: true });
  expect((await getMd(a.id)).text).toContain('qa-aimd-session-title');
  await revokeAll(page);
  const rv = await getMd(a.id);
  expect(rv.status).toBe(200);
  expect(rv.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  expect(rv.text).toContain(MD_MSG_HEAD);
  expect(rv.text).toContain('取り消されています');
  expect(rv.text).not.toContain('qa-aimd');
  const b = await publish(page, { md: true, expiry: '1' });
  await backdateExpiry(b.id);
  const ex = await getMd(b.id);
  expect(ex.status).toBe(200);
  expect(ex.headers.get('cache-control')).toContain('no-store');
  expect(ex.text).toContain(MD_MSG_HEAD);
  expect(ex.text).toContain('公開期限が過ぎています');
  expect(ex.text).not.toContain('qa-aimd');
  // 存在しない ID と形の不正な ID。
  const nf = await getMd('00000000-0000-4000-8000-000000000000');
  expect(nf.status).toBe(200);
  expect(nf.text).toContain('見つかりません');
  const bad = await fetch(`${BASE}/share-api/not-an-id/md`);
  expect(bad.status).toBe(200);
  expect(await bad.text()).toContain(MD_MSG_HEAD);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-share-sheet')).toBeHidden();
  await (await openSheet(page)).getByTestId('tl-share-delete-expired').waitFor();
  await revokeAll(page);
});

test('US267 AI 用 Markdown: パスコード付きの共有には Markdown のリンクが付かず、/md はパスコードのことを Markdown で返し、.md の実物も作られない', async ({ page }) => {
  await seed(page);
  const sheet = await openSheet(page);
  const sw = sheet.getByRole('switch', { name: 'AI用 (Markdown) のリンクも作る' });
  await sheet.getByRole('textbox', { name: /パスコード/ }).fill('qa-aimd-pass-1');
  await expect(sw).toBeDisabled();
  await expect(sheet.getByTestId('tl-share-md-hint')).toContainText('パスコード付きの共有には、AI用 (Markdown) のリンクは付きません');
  const { id } = await publish(page, { md: false });
  const row = sheet.getByTestId('tl-share-row').first();
  await expect(row).toContainText('パスコードあり');
  await expect(row.getByTestId('tl-share-md-none')).toBeVisible();
  await expect(row.getByTestId('tl-share-copy-md')).toHaveCount(0);
  await expect(row.getByTestId('tl-share-md-url')).toHaveCount(0);
  const r = await getMd(id);
  expect(r.status).toBe(200);
  expect(r.text).toContain(MD_MSG_HEAD);
  expect(r.text).toContain('パスコード');
  expect(r.text).not.toContain('qa-aimd');
  expect(await s3Exists(id, 'md')).toBe(false);
  expect((await ddbRecord(id))?.hasMd).toBeUndefined();
  // Markdown をオンにしたあとでパスコードを入れても、.md は作られない。
  await revokeAll(page);
  await sheet.getByRole('textbox', { name: /パスコード/ }).fill('');
  await sheet.getByRole('switch', { name: 'AI用 (Markdown) のリンクも作る' }).click();
  await sheet.getByRole('textbox', { name: /パスコード/ }).fill('qa-aimd-pass-2');
  const b = await publish(page);
  expect(await s3Exists(b.id, 'md')).toBe(false);
  expect((await getMd(b.id)).text).toContain('パスコード');
  await revokeAll(page);
});

test('US268 AI 用 Markdown: 以前の共有 (v1 と、Markdown なしの v2) はこれまでどおり開け、/md は Markdown 版が無いことと発行し直しを案内する', async ({ page, browser }) => {
  // v2 の Markdown なし: Markdown をオフで発行したもの (本変更の前に発行した v2 と同じ形: .md も hasMd も無い)。
  await seed(page);
  const { id, url, sheet } = await publish(page, { md: false });
  expect(await s3Exists(id, 'md')).toBe(false);
  expect(await s3Exists(id, 'json')).toBe(true);
  const row = sheet.getByTestId('tl-share-row').first();
  await expect(row.getByTestId('tl-share-md-none')).toContainText('発行し直すと付けられます');
  const api = await (await fetch(`${BASE}/share-api/${id}`)).json();
  expect(api).toMatchObject({ ok: true, v: 2 });
  const viewer = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const vp = await viewer.newPage();
  await vp.goto(url);
  await expect(vp.getByTestId('share-snapshot-note')).toBeVisible();
  await expect(vp.getByText('qa-aimd-session-title').first()).toBeVisible();
  await viewer.close();
  const r = await getMd(id);
  expect(r.status).toBe(200);
  expect(r.text).toContain(MD_MSG_HEAD);
  expect(r.text).toContain('発行し直して');
  expect(r.text).toContain('AI用 (Markdown)');
  // v1: 固定のフィクスチャは無くなっているので、v1 の形 (v なし、署名付き URL ではなく data を直接返す) の共有を作る。
  const v1Id = crypto.randomUUID();
  const bucket = (await cfg()).shareBucket;
  const v1File = { app: 'retranslate', schema: 'retranslate-timeline-export', version: 1, exportedAt: '2025-12-05T10:00:00.000Z', timezone: 'America/Los_Angeles', items: [{ id: 'entry:v1', kind: 'memo', start: T('2025-12-05T10:00:00-08:00'), end: T('2025-12-05T10:00:00-08:00'), status: 'confirmed', title: 'qa-aimd-v1 old-format memo', evidence: [] }] };
  const tmp = path.join('/projects/sandbox/.scratch', `qa-aimd-v1-${v1Id}.json`);
  writeFileSync(tmp, JSON.stringify(v1File));
  created.push(v1Id);
  aws('s3api', 'put-object', '--bucket', bucket, '--key', `share/${v1Id}.json`, '--body', tmp, '--content-type', 'application/json', '--output', 'json');
  unlinkSync(tmp);
  aws('dynamodb', 'put-item', '--table-name', (await cfg()).shareTable, '--item', JSON.stringify({ pk: { S: 'qa-aimd-v1-owner' }, sk: { S: v1Id }, byShareId: { S: v1Id }, createdAt: { N: String(Date.now()) }, itemCount: { N: '1' }, photoCount: { N: '0' }, revoked: { BOOL: false } }));
  const v1 = await (await fetch(`${BASE}/share-api/${v1Id}`)).json();
  expect(v1.ok).toBe(true);
  expect(v1.data.items[0].title).toBe('qa-aimd-v1 old-format memo');
  expect(v1.url).toBeUndefined();
  const m = await getMd(v1Id);
  expect(m.status).toBe(200);
  expect(m.text).toContain(MD_MSG_HEAD);
  expect(m.text).toContain('古い形式');
  const v = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await v.newPage();
  await p.goto(`${BASE}/share/#${v1Id}`);
  await expect(p.getByRole('heading', { level: 1, name: '共有されたタイムライン' })).toBeVisible();
  await expect(p.getByText('ここでは何も変更できません')).toBeVisible();
  await expect(p.getByTestId('share-snapshot-note')).toHaveCount(0);
  await v.close();
  await revokeAll(page);
});

test('US269 AI 用 Markdown: 取り消すと share/<id>.md の実物も削除され、/md は取り消しを返す', async ({ page }) => {
  await seed(page);
  const { id } = await publish(page, { md: true });
  expect(await s3Exists(id, 'md')).toBe(true);
  expect(await s3Exists(id, 'json')).toBe(true);
  await revokeAll(page);
  expect(await s3Exists(id, 'md')).toBe(false);
  expect(await s3Exists(id, 'json')).toBe(false);
  expect((await getMd(id)).text).toContain('取り消されています');
  // 期限切れの「保存内容を削除」でも .md が消える。
  const b = await publish(page, { md: true, expiry: '1' });
  await backdateExpiry(b.id);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tl-share-sheet')).toBeHidden();
  await (await openSheet(page)).getByTestId('tl-share-delete-expired').waitFor();
  await revokeAll(page);
  expect(await s3Exists(b.id, 'md')).toBe(false);
  expect(await s3Exists(b.id, 'json')).toBe(false);
});

for (const vp of [{ n: '360x780', w: 360, h: 780 }, { n: '1280x800', w: 1280, h: 800 }]) {
  test(`US270 AI 用 Markdown: 共有のシート (${vp.n}) は、警告・確認・Markdown のスイッチ・URL の行まで横にはみ出さず、ボタンが押せる`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await seed(page);
    const sheet = await openSheet(page);
    await cat(page, 'history').click();
    await cat(page, 'captionText').click();
    await sheet.getByRole('checkbox', { name: /内容を確認しました/ }).check();
    await sheet.getByRole('switch', { name: 'AI用 (Markdown) のリンクも作る' }).click();
    expect(await noOverflow(page)).toMatchObject({ doc: true, sheet: true });
    await shot(page, `270-sheet-${vp.n}-form`);
    const { id } = await publish(page, { md: false });
    const row = sheet.getByTestId('tl-share-row').first();
    await expect(row.getByTestId('tl-share-md-url')).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    const o = await noOverflow(page);
    expect(o, JSON.stringify(o)).toMatchObject({ doc: true, sheet: true });
    for (const tid of ['tl-share-copy', 'tl-share-copy-md', 'tl-share-revoke']) {
      const b = await row.getByTestId(tid).boundingBox();
      expect(b, tid).toBeTruthy();
      expect(b!.x + b!.width, tid).toBeLessThanOrEqual(vp.w + 1);
      expect(b!.x, tid).toBeGreaterThanOrEqual(-1);
    }
    await shot(page, `270-sheet-${vp.n}-list`);
    expect((await getMd(id)).text).toContain('### 会話の履歴');
    await revokeAll(page);
  });
}

test('US271 AI 用 Markdown: 現実的な 1 日 (セッション・要約・メモ・写真) の Markdown を、AI がそのまま読める形で出せる', async ({ page }) => {
  await seed(page);
  const { id } = await publish(page, { md: true, on: ['memos'], expiry: '7' });
  const { text } = await getMd(id);
  const head = text.split('\n').slice(0, 60).join('\n');
  writeFileSync('/projects/sandbox/.scratch/md-sample.txt', `${head}\n`);
  expect(text).toContain('qa-aimd-memo');
  expect(text).toContain('Bedrock AgentCore のデモ');
  expect(text).toContain('### メモ');
  expect(text).toContain('qa-aimd-session-title');
  expect(Buffer.byteLength(text)).toBeLessThan(200_000);
  await revokeAll(page);
});
