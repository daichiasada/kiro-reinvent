import { expect, type Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, shot } from './helpers';

// US26-US30, US47-US50: おすすめ (recommendations) in the イベント tab. Preferences, plans and the cached AI plan live on the device.
// The Bedrock day plan is on by default, so tests wait until it has settled (data-ai is not wait/loading) before reading cards.

const BEDROCK = /bedrock-runtime\..*amazonaws\.com/;
const CONVERSE = /bedrock-runtime\..*amazonaws\.com\/model\/[^/]+\/converse/;

async function waitPlan(page: Page) {
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', /^(ready|used-up|failed|off|empty)$/, { timeout: 45_000 });
}

async function openReco(page: Page) {
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  await page.getByTestId('ev-mode-reco').click();
}

async function onboard(page: Page) {
  const form = page.getByTestId('reco-onboarding');
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'セキュリティ', exact: true }).first().click();
  await form.getByRole('button', { name: '200', exact: true }).click();
  await form.getByLabel(/^キーワード/).fill('IAM');
  await form.getByRole('button', { name: 'おすすめを見る' }).click();
}

test('US26 おすすめ: 初回は数タップの質問が出て、答えると日別に第1/第2候補と理由が出る', async ({ page }) => {
  await openReco(page);
  await shot(page, '24-reco-onboarding');
  await checkLayout(page, 'reco-onboarding');
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  const cards = page.getByTestId('reco-card');
  await expect(cards.first()).toBeVisible();
  await expect(page.getByTestId('reco-status')).toContainText('方式:');
  await expect(cards.first()).toHaveAttribute('data-rank', '第1候補');
  const n = await cards.count();
  for (let i = 0; i < n; i++) await expect(cards.nth(i).getByTestId('reco-reason').first()).not.toBeEmpty();
  await page.getByTestId('reco-privacy').getByRole('button').click(); // the notice is collapsed by default
  await expect(page.getByTestId('reco-privacy')).toContainText('端末の中だけ');
  // The Titan embedding normally succeeds; if Bedrock is unreachable the offline notice is shown instead (covered by US29), so do not fail here.
  if (await page.getByTestId('reco-offline').count()) test.info().annotations.push({ type: 'note', description: 'Titan unreachable: rules only' });
  else await expect(page.getByTestId('reco-status')).toContainText('意味検索・候補');
  await shot(page, '25-reco-day');
  await checkLayout(page, 'reco-day');
  // Preferences persist after reload: no onboarding the second time.
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  await expect(page.getByTestId('reco-onboarding')).toHaveCount(0);
  await waitPlan(page);
});

test('US27 おすすめ: 参加するで予定になり一覧にも残り、見送るで差し替わり元に戻せる', async ({ page }) => {
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  const first = page.getByTestId('reco-card').first();
  const title = (await first.getByRole('heading').textContent())!;
  await first.getByRole('button', { name: '参加する' }).click();
  await expect(page.getByTestId('reco-toast')).toContainText('参加予定にしました');
  await expect(page.getByTestId('reco-fixed').filter({ hasText: title })).toBeVisible();
  await waitPlan(page);
  // Candidates after the plan never overlap it: no card shows the same time window as the planned event.
  const fixedTime = (await page.getByTestId('reco-fixed').filter({ hasText: title }).locator('.ev-time strong').first().textContent())!;
  const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const [fs, fe] = fixedTime.split('–').map(toMin);
  for (const t of await page.getByTestId('reco-card').locator('.ev-time strong').allTextContents()) {
    const [cs, ce] = t.split('–').map(toMin);
    expect(cs < fe && fs < ce, `candidate ${t} overlaps planned ${fixedTime}`).toBe(false);
  }
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-list').click();
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await page.getByLabel('イベントを検索').fill(title.slice(0, 30));
  await expect(page.getByTestId('event-card').filter({ has: page.getByRole('heading', { name: title }) }).first()).toHaveAttribute('data-status', 'planned');

  // Skip: the card is replaced; undo brings it back.
  await page.getByTestId('ev-mode-reco').click();
  await page.getByRole('tab', { name: /12\/3/ }).click();
  await waitPlan(page);
  const c = page.getByTestId('reco-card').first();
  const t2 = (await c.getByRole('heading').textContent())!;
  await c.getByRole('button', { name: '見送る' }).click();
  await expect(page.getByTestId('reco-toast')).toContainText('見送りました');
  await expect(page.getByRole('heading', { name: t2, exact: true })).toHaveCount(0);
  // 見送る brings a replacement: the day still has candidates and none of them is the skipped session.
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  expect(await page.getByTestId('reco-card').locator('h4').allTextContents()).not.toContain(t2);
  await shot(page, '26-reco-skipped');
  await page.getByTestId('reco-undo').click();
  await expect(page.getByRole('heading', { name: t2, exact: true }).first()).toBeVisible();
});

test('US28 おすすめ: 連続する候補は会場移動に 30 分以上あり、予定と重ならない', async ({ page }) => {
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  const picks = await page.locator('.reco-slot > .reco-card:first-child, .reco-fixed').evaluateAll((els) =>
    els.map((el) => ({ time: el.querySelector('.ev-time strong')!.textContent!, where: (el as HTMLElement).dataset.venue ?? '' })));
  const m = (s: string) => { const [h, mm] = s.split(':').map(Number); return h * 60 + mm; };
  for (let i = 1; i < picks.length; i++) {
    const [, pe] = picks[i - 1].time.split('–');
    const [ns] = picks[i].time.split('–');
    const gap = m(ns) - m(pe);
    expect(gap).toBeGreaterThanOrEqual(0);
    if (!picks[i - 1].where || !picks[i].where || picks[i - 1].where !== picks[i].where) expect(gap).toBeGreaterThanOrEqual(30);
  }
});

test('US29 おすすめ: 意味検索が使えなくても、簡易おすすめと通知が出る', async ({ page }) => {
  // Deny the Bedrock embedding call.
  await page.route(/bedrock-runtime\..*amazonaws\.com\/model\/amazon\.titan-embed/, (r) => r.abort());
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  await expect(page.getByTestId('reco-offline')).toContainText('オフライン用の簡易おすすめ');
  await expect(page.getByTestId('reco-status')).toContainText('簡易');
});

test('US30 おすすめ: メモを使っても、メモ由来の語は Bedrock への送信に含まれない', async ({ page }) => {
  // Seed a memo whose repeated words would become memo terms (Latin 3+ letters, katakana runs).
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const now = Date.now();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').put({ id: 'qa-memo-r', title: 'zebraquartz zebraquartz メモ', createdAt: now, updatedAt: now });
      for (let i = 0; i < 3; i++) tx.objectStore('entries').put({ id: `qa-memo-e${i}`, reportId: 'qa-memo-r', kind: 'text', text: 'zebraquartz クォーツゼブラ クォーツゼブラ', at: now + i, updatedAt: now + i });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });
  const bodies: string[] = [];
  const urls: string[] = [];
  page.on('request', (r) => { if (BEDROCK.test(r.url())) { urls.push(r.url()); bodies.push(r.postDataBuffer()?.toString('utf8') ?? ''); } });
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  const form = page.getByTestId('reco-onboarding');
  await form.getByRole('button', { name: 'セキュリティ', exact: true }).first().click();
  await form.getByLabel(/^キーワード/).fill('IAM');
  await form.getByRole('switch', { name: 'メモを使う' }).click();
  await expect(form).toContainText('サーバーには送りません');
  await expect(form).toContainText('使う語:');
  await expect(form).toContainText('zebraquartz');
  await form.getByRole('button', { name: 'おすすめを見る' }).click();
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  await expect(page.getByTestId('reco-status')).not.toContainText('準備中');
  await waitPlan(page);
  expect(bodies.some((b) => b.toLowerCase().includes('iam'))).toBe(true); // the embedding request was observed
  // The Bedrock day plan request (Converse with the forced tool) was observed too, and is checked by the same loop.
  expect(urls.some((u) => CONVERSE.test(u)), 'no Converse request for the AI plan').toBe(true);
  expect(bodies.some((b) => b.includes('day_plan') && b.includes('候補'))).toBe(true);
  for (const b of bodies) {
    expect(b).not.toContain('zebraquartz');
    expect(b).not.toContain('クォーツ');
  }
  // cleanup the seeded memo
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise<void>((res) => {
      const tx = db.transaction(['reports', 'entries'], 'readwrite');
      tx.objectStore('reports').delete('qa-memo-r');
      for (let i = 0; i < 3; i++) tx.objectStore('entries').delete(`qa-memo-e${i}`);
      tx.oncomplete = () => res();
    });
    db.close();
  });
});

// ---------- Bedrock day plan (FEAT-004) ----------
type Ev = { id: string; title: string; start: string; end: string; code?: string; type: string; label?: string; venueId?: string };
const bundled: Ev[] = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../web/src/data/events.json'), 'utf8')).events;
const byId = new Map(bundled.map((e) => [e.id, e]));
const DAY = '2026-12-02';
const ms = (iso: string) => +new Date(iso);
// A security breakout session in the early afternoon of 12/2, planned before the AI plan is made.
const seeded = bundled.find((e) => e.start.startsWith(`${DAY}T13`) && /^SEC\d+$/.test(e.code ?? '') && e.label === 'Breakout session') ?? bundled.find((e) => e.start.startsWith(`${DAY}T13`) && e.type === 'session')!;

async function seedPlan(page: Page, eventId: string) {
  await page.goto('/');
  await goTab(page, 'events');
  await expect(page.getByText(/^スタンプ \d+\/\d+$/)).toBeVisible();
  await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('retranslate'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('plans', 'readwrite');
      tx.objectStore('plans').put({ eventId: id, status: 'planned', via: 'manual' });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, eventId);
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
}

/** Every card of the AI plan: event id, code, rank, source, as shown. */
const shownCards = (page: Page) => page.getByTestId('reco-card').evaluateAll((els) => els.map((el) => {
  const d = (el as HTMLElement).dataset;
  return { id: d.eventId!, code: d.code ?? '', rank: d.rank!, source: d.source!, venue: d.venue ?? '', title: el.querySelector('h4')?.textContent ?? '' };
}));

test('US47 おすすめ: 既定で Bedrock の AI プラン (要約・理由・代わり) が出て、表示は予定・時間・移動の決まりを守る', async ({ page }) => {
  const converse: string[] = [];
  page.on('request', (r) => { if (CONVERSE.test(r.url())) converse.push(r.postDataBuffer()?.toString('utf8') ?? ''); });
  await seedPlan(page, seeded.id);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await expect(page.getByTestId('reco-ai-notice')).toContainText('メモの内容とメモ由来の語は送りません');
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'ready');
  await expect(page.getByTestId('reco-status')).toContainText(/Bedrock \(Nova 2 Lite\)・絞り込み .*・候補 \d+ 件・生成 \d\d:\d\d/);
  const plan = page.getByTestId('reco-ai-plan');
  await expect(plan.getByTestId('reco-ai-summary')).not.toBeEmpty();
  // Only the top ~30 candidates are sent (c0..c29), and the seeded plan is part of the request as a planned title.
  const body = converse.find((b) => b.includes('day_plan') && b.includes(`日付: ${DAY}`))!;
  expect(body, 'no Converse request for the day').toBeTruthy();
  const ids = [...new Set([...body.matchAll(/c(\d+) \| \d\d:\d\d-\d\d:\d\d/g)].map((m) => m[1]))];
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.length).toBeLessThanOrEqual(30);
  expect(body).toContain(seeded.title.replace(/"/g, '\\"'));

  const cards = await shownCards(page);
  expect(cards.some((c) => c.source === 'ai'), 'no AI pick shown').toBe(true);
  for (const r of await page.getByTestId('reco-card').getByTestId('reco-reason').allTextContents()) expect(r.trim().length).toBeGreaterThan(0);
  // Every shown session exists in the bundled catalog on that day, with the code shown.
  for (const c of cards) {
    const e = byId.get(c.id);
    expect(e, `unknown event ${c.id}`).toBeTruthy();
    expect(e!.start.slice(0, 10)).toBe(DAY);
    expect(c.code).toBe(e!.code ?? '');
  }
  // The seeded plan is shown as fixed and nothing shown overlaps it; picks do not overlap each other and cross-venue hops have 30+ minutes.
  await expect(page.getByTestId('reco-fixed').filter({ hasText: seeded.title })).toBeVisible();
  const sameVenue = (a?: string, b?: string) => !!a && !!b && (a === b || [a, b].every((v) => v === 'wynn' || v === 'encore'));
  for (const c of cards) {
    const e = byId.get(c.id)!;
    expect(ms(e.start) < ms(seeded.end) && ms(seeded.start) < ms(e.end), `${c.title} overlaps the planned session`).toBe(false);
  }
  const picks = cards.filter((c) => c.rank === '第1候補').map((c) => byId.get(c.id)!);
  expect(new Set(picks.map((e) => /^[A-Z]+\d+/.exec(e.code ?? e.id)?.[0])).size).toBe(picks.length);
  const chain = [...picks, seeded].sort((a, b) => ms(a.start) - ms(b.start));
  for (let i = 1; i < chain.length; i++) {
    const gap = (ms(chain[i].start) - ms(chain[i - 1].end)) / 60000;
    expect(gap, `${chain[i - 1].title} -> ${chain[i].title}`).toBeGreaterThanOrEqual(0);
    if (!sameVenue(chain[i - 1].venueId, chain[i].venueId)) expect(gap, `${chain[i - 1].title} -> ${chain[i].title} needs 30 min`).toBeGreaterThanOrEqual(30);
  }
  await shot(page, '27-reco-ai-plan');
  await checkLayout(page, 'reco-ai-plan');
});

test('US48 おすすめ: 同じ条件の日は端末のキャッシュから出て Bedrock を呼ばない。作り直す・入れ替える・通知は 1 回だけ', async ({ page }) => {
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'ready');
  const before = await shownCards(page);
  await page.getByTestId('reco-ai-notice').getByRole('button', { name: '確認しました' }).click();
  await expect(page.getByTestId('reco-ai-notice')).toHaveCount(0);

  const converse: string[] = [];
  page.on('request', (r) => { if (CONVERSE.test(r.url())) converse.push(r.url()); });
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco-status')).toContainText('(キャッシュ)');
  expect(await shownCards(page)).toEqual(before);
  expect(converse, 'cached day called Bedrock').toHaveLength(0);
  await expect(page.getByTestId('reco-ai-notice')).toHaveCount(0); // shown once

  // One-tap swap: the alternative becomes the first candidate of its slot (kept in the cache).
  const slot = page.locator('.reco-slot').filter({ has: page.getByTestId('reco-swap') }).first();
  const altTitle = (await slot.locator('[data-rank="第2候補"]').first().getByRole('heading').textContent())!;
  await slot.getByTestId('reco-swap').first().click();
  await expect(page.locator('.reco-slot > .reco-card:first-child').filter({ has: page.getByRole('heading', { name: altTitle, exact: true }) })).toBeVisible();

  // 参加する on an AI pick keeps the plan: no new Converse call, the accepted pick becomes a fixed plan and the other AI picks stay.
  const aiPicks = (await shownCards(page)).filter((c) => c.rank === '第1候補' && c.source === 'ai');
  expect(aiPicks.length, 'no AI pick to accept').toBeGreaterThan(0);
  const accepted = aiPicks[0];
  const droppedCount = async () => Number(/AI の候補 (\d+) 件を除外/.exec((await page.getByTestId('reco-ai-plan').textContent()) ?? '')?.[1] ?? 0);
  const droppedBefore = await droppedCount();
  await page.locator(`[data-testid="reco-card"][data-event-id="${accepted.id}"]`).getByRole('button', { name: '参加する' }).click();
  await expect(page.getByTestId('reco-fixed').filter({ hasText: accepted.title })).toBeVisible();
  await page.waitForTimeout(2000); // longer than the 400 ms debounce
  if (aiPicks.length > 1) {
    expect(converse, '参加する regenerated the AI plan').toHaveLength(0);
    await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'ready');
    const after = await shownCards(page);
    for (const c of aiPicks.slice(1)) expect(after.some((x) => x.id === c.id && x.rank === '第1候補' && x.source === 'ai'), `${c.title} was reshuffled`).toBe(true);
    // The accepted pick is not reported as a pick the model got wrong.
    expect(await droppedCount()).toBe(droppedBefore);
  } else {
    // The only AI pick was used up: the cached plan stays, no new plan is made automatically (US52).
    expect(converse, 'using up the AI picks regenerated the plan').toHaveLength(0);
    await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'used-up');
  }
  converse.length = 0;

  // 作り直す always calls Bedrock again.
  await page.getByTestId('reco-ai-regen').click();
  await expect.poll(() => converse.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await waitPlan(page);
  await expect(page.getByTestId('reco-status')).not.toContainText('(キャッシュ)');
});

test('US49 おすすめ: Bedrock が失敗するとルールのおすすめと通知に切り替わる', async ({ page }) => {
  await page.route(CONVERSE, (r) => r.abort());
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'failed');
  await expect(page.getByTestId('reco-ai-fallback')).toContainText('AI を使えませんでした。端末内のおすすめを表示します');
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  expect(new Set((await shownCards(page)).map((c) => c.source))).toEqual(new Set(['rule']));
  await expect(page.getByTestId('reco-ai-plan')).toHaveCount(0);
  await expect(page.getByTestId('reco-status')).toContainText('意味検索・候補');
  await shot(page, '28-reco-ai-fallback');
});

test('US50 おすすめ: AI をオフにすると Bedrock に送らず、端末内のおすすめとその旨が出る', async ({ page }) => {
  await openReco(page);
  await onboard(page);
  await waitPlan(page);
  await page.getByTestId('reco-edit').click();
  const form = page.getByTestId('reco-onboarding');
  await expect(form.getByTestId('reco-ai-disclosure')).toContainText('メモの内容とメモ由来の語は送りません');
  const sw = form.getByRole('switch', { name: /AI で 1 日のプランを作る/ });
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  const converse: string[] = [];
  page.on('request', (r) => { if (CONVERSE.test(r.url())) converse.push(r.url()); });
  await form.getByRole('button', { name: 'おすすめを見る' }).click();
  await page.getByRole('tab', { name: /12\/3/ }).click();
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'off');
  await expect(page.getByTestId('reco-ai-off')).toContainText('AI プランはオフです');
  await expect(page.getByTestId('reco-card').first()).toBeVisible();
  await expect(page.getByTestId('reco-ai-plan')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(converse).toHaveLength(0);
  // The choice persists.
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'off');
});

// ---------- review v2 fixes: used-up plans and real failures (Converse replaced by a fixed model answer) ----------
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST', 'access-control-expose-headers': '*' };
/** Answers every Converse call with the given day_plan tool input and counts the calls (preflights excluded). */
async function fakeConverse(page: Page, picks: { id: string; reason: string; alts: unknown[] }[]) {
  const calls: string[] = [];
  await page.route(CONVERSE, (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    calls.push(r.request().postData() ?? '');
    return r.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({
        output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: `qa-${calls.length}`, name: 'day_plan', input: { summary: 'QA の固定プランです。', picks } } }] } },
        stopReason: 'tool_use',
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        metrics: { latencyMs: 5 },
      }),
    });
  });
  return calls;
}

test('US52 おすすめ: AI の候補をすべて「参加する」にしても失敗表示は出ず、開き直しても日を切り替えても Bedrock を呼び直さない', async ({ page }) => {
  const calls = await fakeConverse(page, [{ id: 'c0', reason: 'QA の理由', alts: [] }]);
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'ready');
  expect(calls.filter((b) => b.includes(`日付: ${DAY}`))).toHaveLength(1);
  const ai = (await shownCards(page)).filter((c) => c.rank === '第1候補' && c.source === 'ai');
  expect(ai, 'exactly one AI pick expected from the fixed answer').toHaveLength(1);

  // Accept the only AI pick: used up, not failed, and no new plan.
  const n = calls.length;
  await page.locator(`[data-testid="reco-card"][data-event-id="${ai[0].id}"]`).getByRole('button', { name: '参加する' }).click();
  await expect(page.getByTestId('reco-fixed').filter({ hasText: ai[0].title })).toBeVisible();
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'used-up');
  await expect(page.getByTestId('reco-ai-used-up')).toContainText('選び終えました');
  await expect(page.getByTestId('reco-ai-fallback')).toHaveCount(0);
  await expect(page.getByTestId('reco-card').first()).toBeVisible(); // the rule plan fills the rest of the day
  await page.waitForTimeout(2000); // longer than the 400 ms debounce
  expect(calls.length, 'using up the AI picks called Bedrock').toBe(n);
  await shot(page, '29-reco-ai-used-up');

  // Remount (一覧 -> おすすめ), switch to another day and back, and reload: the cached used-up plan is shown each time.
  const check = async (label: string) => {
    await waitPlan(page);
    await expect(page.getByTestId('reco'), label).toHaveAttribute('data-ai', 'used-up');
    await expect(page.getByTestId('reco-status')).toContainText('(キャッシュ)');
    await expect(page.getByTestId('reco-ai-fallback')).toHaveCount(0);
    await page.waitForTimeout(1500);
  };
  await page.getByTestId('ev-mode-list').click();
  await page.getByTestId('ev-mode-reco').click();
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await check('remount');
  await page.getByRole('tab', { name: /12\/3/ }).click();
  await waitPlan(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await check('day switch');
  await page.reload();
  await goTab(page, 'events');
  await page.getByTestId('ev-mode-reco').click();
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await check('reload');
  expect(calls.filter((b) => b.includes(`日付: ${DAY}`)), 'the used-up day called Bedrock again').toHaveLength(1);

  // Only 作り直す makes a new plan.
  await page.getByTestId('reco-ai-regen').click();
  await expect.poll(() => calls.filter((b) => b.includes(`日付: ${DAY}`)).length, { timeout: 30_000 }).toBe(2);
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'ready');
});

test('US53 おすすめ: AI の答えに使える候補が 1 件もないときだけ「AI を使えませんでした」が出る', async ({ page }) => {
  await fakeConverse(page, [{ id: 'c99', reason: '存在しない候補', alts: [] }, { id: 'x1', reason: '形式が違う', alts: [] }]);
  await openReco(page);
  await onboard(page);
  await page.getByRole('tab', { name: /12\/2/ }).click();
  await waitPlan(page);
  await expect(page.getByTestId('reco')).toHaveAttribute('data-ai', 'failed');
  await expect(page.getByTestId('reco-ai-fallback')).toContainText('AI を使えませんでした。端末内のおすすめを表示します');
  await expect(page.getByTestId('reco-ai-fallback')).toContainText('AI の答えに、表示できる候補がありませんでした。');
  await expect(page.getByTestId('reco-ai-used-up')).toHaveCount(0);
  expect(new Set((await shownCards(page)).map((c) => c.source))).toEqual(new Set(['rule']));
});
