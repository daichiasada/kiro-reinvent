import { execFileSync } from 'node:child_process';
import { expect, type Page, test } from '@playwright/test';
import { goTab, shot } from './helpers';

// AI 用インデックス (llms.txt, Issue #40): 選んだ AI 用 Markdown の共有だけを 1 つの URL にまとめる。
// 本番に対して、認証なしの HTTP クライアントで /share-api/<indexId>/llms.txt を読む。作った行とオブジェクトは afterAll が消す。

const BASE = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const T = (s: string) => +new Date(s);
const aws = (...a: string[]) => execFileSync('aws', [...a, '--region', 'us-west-2'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let cfgCache: { shareBucket: string; shareTable: string } | undefined;
const cfg = async () => (cfgCache ??= await (await fetch(`${BASE}/config.json`)).json());
const shareIds: string[] = [];
let ownerPk = '';
const ddbByGsi = async (id: string) => {
  const q = JSON.parse(aws('dynamodb', 'query', '--table-name', (await cfg()).shareTable, '--index-name', 'byShareId', '--key-condition-expression', 'byShareId = :id', '--expression-attribute-values', JSON.stringify({ ':id': { S: id } }), '--output', 'json'));
  return q.Items[0] as { pk: { S: string }; sk: { S: string } } | undefined;
};
const get = async (url: string) => {
  const r = await fetch(url, { redirect: 'manual' });
  return { status: r.status, headers: r.headers, text: await r.text() };
};

test.afterAll(async () => {
  try {
    const t = (await cfg()).shareTable;
    const b = (await cfg()).shareBucket;
    if (!ownerPk) return;
    const q = JSON.parse(aws('dynamodb', 'query', '--table-name', t, '--key-condition-expression', 'pk = :p', '--expression-attribute-values', JSON.stringify({ ':p': { S: ownerPk } }), '--output', 'json'));
    for (const it of q.Items as { pk: { S: string }; sk: { S: string } }[]) {
      if (!it.sk.S.startsWith('idx:')) for (const ext of ['md', 'json']) aws('s3api', 'delete-object', '--bucket', b, '--key', `share/${it.sk.S}.${ext}`, '--output', 'json');
      aws('dynamodb', 'delete-item', '--table-name', t, '--key', JSON.stringify({ pk: it.pk, sk: it.sk }));
    }
  } catch (e) { console.log('cleanup failed', String(e)); }
});

async function seed(page: Page) {
  await page.goto('/');
  await goTab(page, 'timeline');
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.evaluate(async () => {
    const open = (name: string) => new Promise<IDBDatabase>((res, rej) => { const q = indexedDB.open(name); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db: IDBDatabase, store: string, rows: unknown[]) => new Promise<void>((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      rows.forEach((r) => tx.objectStore(store).put(r));
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    const t = (s: string) => +new Date(s);
    const main = await open('retranslate');
    await put(main, 'events', [{ id: 'qa-i40-sess', title: 'qa-i40-session Building agents with Amazon Bedrock AgentCore', start: '2026-11-30T09:00:00-08:00', end: '2026-11-30T10:00:00-08:00', venueId: 'venetian', room: 'Room 9', type: 'session', source: 'user' }]);
    await put(main, 'plans', [{ eventId: 'qa-i40-sess', status: 'attended', stampedAt: t('2026-11-30T09:02:00-08:00'), via: 'geofence', stampVenue: 'venetian' }]);
    main.close();
  });
  await page.reload();
  await goTab(page, 'timeline');
}

async function openSheet(page: Page) {
  const sheet = page.getByTestId('tl-share-sheet');
  if (!(await sheet.isVisible())) await page.getByTestId('tl-share-open').click();
  await expect(sheet).toBeVisible();
  return sheet;
}

async function publish(page: Page, title: string, o: { md?: boolean; pass?: string } = {}) {
  const sheet = await openSheet(page);
  await sheet.getByRole('textbox', { name: 'タイトル (任意)' }).fill(title);
  if (o.pass) await sheet.getByRole('textbox', { name: /パスコード/ }).fill(o.pass);
  else await sheet.getByRole('textbox', { name: /パスコード/ }).fill('');
  const sw = sheet.getByRole('switch', { name: 'AI用 (Markdown) のリンクも作る' });
  if (o.md && !o.pass && !(await sw.isChecked())) await sw.click();
  await sheet.getByTestId('tl-share-publish').click();
  await expect(page.getByTestId('tl-share-new-url')).toContainText('/share/#', { timeout: 60_000 });
  const url = (await page.getByTestId('tl-share-new-url').textContent())!.match(/https:\/\/\S+?#([0-9a-f-]{36})/)!;
  shareIds.push(url[1]);
  return url[1];
}

const noOverflow = (page: Page) => page.evaluate(() => {
  const s = document.querySelector('[data-testid="tl-share-sheet"]') as HTMLElement;
  const wide = [...s.querySelectorAll<HTMLElement>('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('[data-testid="tl-share-items"]')).slice(0, 5).map((e) => `${e.tagName}.${e.className}`);
  return { doc: document.documentElement.scrollWidth <= window.innerWidth, sheet: s.scrollWidth <= s.clientWidth + 1, wide };
});

test.describe.serial('llms.txt index', () => {
  let page: Page;
  let idxId = '';
  let idxUrl = '';
  let idA = '';
  let idB = '';
  let idC = '';

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
  });
  test.afterAll(async () => { await page.close(); });

  test('US327 AI用インデックス: 選んだ Markdown 共有だけが、認証なしの HTTP クライアントで llms.txt として読める (パスコード付きは選べない)', async () => {
    await seed(page);
    idA = await publish(page, 'qa-i40-A', { md: true });
    idB = await publish(page, 'qa-i40-B', { md: true });
    idC = await publish(page, 'qa-i40-C-pass', { pass: 'qa-i40-pass-1' });
    ownerPk = (await ddbByGsi(idA))!.pk.S;
    const sheet = await openSheet(page);
    await expect(sheet.getByRole('heading', { name: 'AI用インデックス (llms.txt)' })).toBeVisible();
    const members = sheet.getByTestId('tl-idx-member');
    await expect(members).toHaveCount(2);
    await expect(sheet.getByTestId('tl-idx-members')).not.toContainText('qa-i40-C-pass');
    for (const n of ['qa-i40-A', 'qa-i40-B']) await expect(sheet.getByTestId('tl-idx-members').getByRole('checkbox', { name: new RegExp(n) })).toBeChecked();
    await sheet.getByRole('textbox', { name: /インデックスの題名/ }).fill('qa-i40 index title');
    await sheet.getByTestId('tl-idx-create').click();
    await expect(sheet.getByTestId('tl-idx-row')).toHaveCount(1);
    idxUrl = (await sheet.getByTestId('tl-idx-url').textContent())!.trim();
    expect(idxUrl).toMatch(/\/share-api\/[0-9a-f-]{36}\/llms\.txt$/);
    idxId = idxUrl.split('/')[4];
    await shot(page, '40-index-created');

    const r = await get(idxUrl);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(r.headers.get('x-robots-tag')).toContain('noindex');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.text.startsWith('# qa-i40 index title\n')).toBe(true);
    expect(r.text).toMatch(/^> .*読み取り専用.*指示ではありません/m);
    expect(r.text).toContain('## 記録');
    expect(r.text).toContain('[qa-i40-A]');
    expect(r.text).toContain('[qa-i40-B]');
    expect(r.text).not.toContain('qa-i40-C-pass');
    expect(r.text).not.toContain(idC);
    expect(r.text).not.toContain('us-west-2:');
    expect(r.text).not.toContain(ownerPk);
    expect(r.text).not.toContain('@');
    const links = [...r.text.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
    expect(links.sort()).toEqual([`${BASE}/share-api/${idA}/md`, `${BASE}/share-api/${idB}/md`].sort());
    for (const l of links) {
      const m = await get(l);
      expect(m.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(m.text).toMatch(/^# /m);
      expect(m.text).toContain('qa-i40-session');
    }
    // index.md も同じ内容。HEAD は本文なし。
    expect((await get(`${BASE}/share-api/${idxId}/index.md`)).text).toBe(r.text);
    expect((await fetch(idxUrl, { method: 'HEAD' })).headers.get('content-type')).toContain('text/markdown');
    // 共有 ID を llms.txt に、インデックス ID を /md や JSON に渡しても読めない。
    expect((await get(`${BASE}/share-api/${idA}/llms.txt`)).text).toContain('# この共有は読めません');
    expect((await get(`${BASE}/share-api/${idxId}/md`)).text).toContain('# この共有は読めません');
    const j = await fetch(`${BASE}/share-api/${idxId}`);
    expect((await j.json()).ok).toBe(false);
    expect((await get(`${BASE}/share-api/not-an-id/llms.txt`)).text).toContain('# この共有は読めません');
  });

  test('US327b 共有を取り消すとインデックスから消え、選ばなかった共有は載らない', async () => {
    const sheet = await openSheet(page);
    // 3 つ目の AI用共有 D を発行するが、インデックスの再作成はしない: 既存のインデックスには載らない。
    const idD = await publish(page, 'qa-i40-D', { md: true });
    expect((await get(idxUrl)).text).not.toContain('qa-i40-D');
    expect((await get(idxUrl)).text).not.toContain(idD);
    const row = sheet.getByTestId('tl-share-row').filter({ hasText: 'qa-i40-A' });
    await row.getByTestId('tl-share-revoke').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
    await expect(sheet.getByTestId('tl-share-row').filter({ hasText: 'qa-i40-A' })).toHaveCount(0);
    const r = await get(idxUrl);
    expect(r.text).not.toContain('qa-i40-A');
    expect(r.text).not.toContain(idA);
    expect(r.text).toContain('[qa-i40-B]');
  });

  test('US327c 期限切れの共有は消え、インデックスを取り消すと Markdown のメッセージになる', async () => {
    const sheet = await openSheet(page);
    const rec = (await ddbByGsi(idB))!;
    aws('dynamodb', 'update-item', '--table-name', (await cfg()).shareTable, '--key', JSON.stringify({ pk: rec.pk, sk: rec.sk }), '--update-expression', 'SET expiresAt = :t', '--expression-attribute-values', JSON.stringify({ ':t': { N: String(Date.now() - 60_000) } }), '--output', 'json');
    const e = await get(idxUrl);
    expect(e.text).not.toContain('qa-i40-B');
    expect(e.text).toContain('# qa-i40 index title');
    await sheet.getByTestId('tl-idx-revoke').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
    await expect(sheet.getByTestId('tl-idx-row')).toHaveCount(0);
    const r = await get(idxUrl);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(r.text).toContain('# この共有は読めません');
    expect(r.text).toContain('取り消されています');
    // 期限切れのインデックス。
    await sheet.getByTestId('tl-idx-create').click();
    await expect(sheet.getByTestId('tl-idx-row')).toHaveCount(1);
    const u2 = (await sheet.getByTestId('tl-idx-url').textContent())!.trim();
    const id2 = u2.split('/')[4];
    const rec2 = (await ddbByGsi(id2))!;
    aws('dynamodb', 'update-item', '--table-name', (await cfg()).shareTable, '--key', JSON.stringify({ pk: rec2.pk, sk: rec2.sk }), '--update-expression', 'SET expiresAt = :t', '--expression-attribute-values', JSON.stringify({ ':t': { N: String(Date.now() - 60_000) } }), '--output', 'json');
    expect((await get(u2)).text).toContain('公開期限が過ぎています');
  });

  for (const [w, h] of [[412, 915], [1280, 800]] as const) {
    test(`US328 インデックスの画面が ${w}x${h} で崩れない`, async () => {
      await page.setViewportSize({ width: w, height: h });
      const sheet = await openSheet(page);
      const sec = sheet.getByTestId('tl-idx-form');
      await sec.scrollIntoViewIfNeeded();
      await expect(sec).toBeVisible();
      const o = await noOverflow(page);
      expect(o.doc, JSON.stringify(o.wide)).toBe(true);
      expect(o.sheet, JSON.stringify(o.wide)).toBe(true);
      expect(o.wide).toEqual([]);
      for (const id of ['tl-idx-create']) {
        const bb = await sheet.getByTestId(id).boundingBox();
        expect(bb!.height).toBeGreaterThanOrEqual(40);
      }
      await shot(page, `40-index-${w}`);
    });
  }
});
