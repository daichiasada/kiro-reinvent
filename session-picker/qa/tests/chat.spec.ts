import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLayout } from './layoutAssert';
import { chatReply, mockChat, openForm } from './ui';

// Chat, form sync and session memory. /api/chat and /api/recommend are fixed with page.route (no Bedrock).
// Run: cd web && npm run build; cd ../qa && LOCAL_PREVIEW=1 npx playwright test tests/chat.spec.ts
const __dirname = fileURLToPath(new URL('.', import.meta.url));
const events = JSON.parse(readFileSync(join(__dirname, '../../web/src/data/events.json'), 'utf8')).events as { id: string; code?: string; title: string; start: string; end: string; room?: string; venueId?: string }[];
const pick = events.filter((e) => e.code && /^[A-Z]{3}3/.test(e.code) && e.start.startsWith('2026-12-01')).slice(0, 2);
const item = (e: (typeof pick)[number], reason: string) => ({ id: e.id, code: e.code, title: e.title, titleJa: e.title, start: e.start, end: e.end, room: e.room ?? '', venueId: e.venueId ?? '', track: 'AI', level: 3, format: 'ワークショップ', reason, source: 'ai' });
const recoBody = { ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: '条件に合わせて選びました', dropped: 0, inputHash: '0123456789abcdef', days: [{ date: '2026-12-01', items: [item(pick[0], '理由A'), item(pick[1], '理由B')] }] };
const OUT = join(__dirname, '../test-results/chat');
mkdirSync(OUT, { recursive: true });

async function mockReco(page: Page) {
  const bodies: any[] = [];
  await page.route('**/api/recommend', async (r) => {
    bodies.push(JSON.parse(r.request().postData() ?? '{}'));
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(recoBody) });
  });
  return bodies;
}
const say = async (page: Page, text: string) => {
  await page.getByTestId('chat-input').fill(text);
  await page.getByTestId('chat-send').click();
};
const stored = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('reinvent-picker:session:v1') ?? 'null'));

test('one question at a time, conditions land in the form, form edits reach the next request', async ({ page }) => {
  const calls = await mockChat(page, (b, n) =>
    n === 1
      ? { body: chatReply({ reply: 'どの形式が好みですか。', input: { ...chatReply().input, tracks: ['AIM'], keywords: 'Bedrock' }, changed: ['tracks', 'keywords'], summary: 'Bedrock に関心' }) }
      : { body: chatReply({ reply: '何日に参加しますか。', input: { ...b.state.input }, quickReplies: ['12/1 だけ', '全日程'], summary: 'Bedrock に関心。形式を確認' }) },
  );
  await page.goto('/');
  await expect(page.getByTestId('msg-greeting')).toBeVisible();
  await expect(page.getByTestId('privacy')).toContainText('AWS Bedrock');
  await expect(page.getByTestId('privacy')).toContainText('サーバーには保存しません');
  await say(page, 'Bedrock を学びたい');
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/どの形式が好みですか/);
  // chat -> form
  await openForm(page);
  await expect(page.getByTestId('in-keywords')).toHaveValue('Bedrock');
  await expect(page.getByTestId('chip-AIM')).toHaveAttribute('aria-pressed', 'true');
  // form -> chat (next request carries the edit and the previous turns)
  await page.getByTestId('chip-SEC').click();
  await page.getByRole('button', { name: /詳細な条件/ }).click();
  await page.getByTestId('in-avoid').fill('sponsored');
  await page.getByTestId('quick-replies').getByRole('button', { name: 'ハンズオン' }).click();
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/何日に参加しますか/);
  expect(calls).toHaveLength(2);
  const b = calls[1].body;
  expect(b.message).toBe('ハンズオン');
  expect(b.state.input.tracks.sort()).toEqual(['AIM', 'SEC']);
  expect(b.state.input.avoid).toBe('sponsored');
  expect(b.state.turns.map((t: any) => t.role)).toEqual(['user', 'assistant']);
  expect(b.state.turns[0].text).toBe('Bedrock を学びたい');
  expect(b.state.summary).toBe('Bedrock に関心');
  expect(b.state.turnCount).toBe(1);
  // OAC needs the body hash on every POST.
  expect(calls[1].headers['x-amz-content-sha256']).toBe(createHash('sha256').update(JSON.stringify(b)).digest('hex'));
  await expect(page.getByTestId('chat-count')).toHaveText(/発言 2 \/ 20/);
  await page.screenshot({ path: join(OUT, 'conversation.png'), fullPage: true });
  expect(await assertLayout(page)).toEqual([]);
});

test('recommend from the chat, then adjust by chat re-runs the recommendation', async ({ page }) => {
  const reco = await mockReco(page);
  await mockChat(page, (b) => ({ body: chatReply({ reply: 'ハンズオン寄りにしました。', input: { ...b.state.input, goal: 'handson', formats: ['workshop', 'builders'] }, ready: true, changed: ['goal', 'formats'] }) }));
  await page.goto('/');
  await page.getByTestId('chat-recommend').click();
  await expect(page.getByTestId('results')).toBeVisible();
  expect(reco).toHaveLength(1);
  await expect(page.getByText('結果への要望')).toBeVisible();
  await say(page, 'もっとハンズオン寄りに');
  await expect.poll(() => reco.length).toBe(2);
  expect(reco[1].formats).toEqual(['workshop', 'builders']);
  await expect(page.getByTestId('results')).toBeVisible();
  // chat panel on the right of the results (1280 baseline), full viewport height
  const c = await page.getByTestId('chat').boundingBox();
  const r = await page.getByTestId('results').boundingBox();
  expect(r!.x + r!.width).toBeLessThanOrEqual(c!.x + 1);
  expect(c!.x + c!.width).toBeGreaterThanOrEqual(1279);
  expect(Math.round(c!.height)).toBe(800);
  expect(await assertLayout(page)).toEqual([]);
});

test('turn limit: no more sends, guidance shown', async ({ page }) => {
  const calls = await mockChat(page, () => ({ body: chatReply() }));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('reinvent-picker:session:v1'))
      sessionStorage.setItem('reinvent-picker:session:v1', JSON.stringify({ memory: { summary: '', turns: [], turnCount: 20 }, input: { experience: 'saa', goal: 'handson', tracks: [], keywords: '', formats: [], days: ['2026-12-01'], timeFrom: '08:00', timeTo: '20:00', venues: [], avoid: '', englishAnxiety: false, perDay: 5 }, extras: {} }));
  });
  await page.goto('/');
  await expect(page.getByTestId('chat-limit')).toBeVisible();
  await expect(page.getByTestId('chat-input')).toBeDisabled();
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await expect(page.getByTestId('chat-recommend')).toBeEnabled();
  expect(calls).toHaveLength(0);
  expect(await assertLayout(page)).toEqual([]);
});

test('memory compression: turns stay within N, the summary is replaced, old text is not resent', async ({ page }) => {
  const calls = await mockChat(page, (b, n) => ({ body: chatReply({ reply: `返事${n}`, input: b.state.input, summary: `要約${n}`, quickReplies: [] }) }));
  await page.goto('/');
  for (let i = 1; i <= 5; i++) {
    await say(page, `発言${i}`);
    await expect(page.getByTestId('chat-count')).toHaveText(new RegExp(`発言 ${i} /`));
  }
  expect(calls).toHaveLength(5);
  expect(calls[4].body.state.turns).toHaveLength(6);
  expect(calls[4].body.state.turns[0].text).toBe('発言2');
  // turn 5 request carries the last 6 of the 8 earlier messages (発言2 on), and summary 4
  expect(calls[4].body.state.summary).toBe('要約4');
  // after turn 5: 10 messages exchanged, only the last 6 are kept
  const s = await stored(page);
  expect(s.memory.turns).toHaveLength(6);
  expect(s.memory.turns[0].text).toBe('発言3');
  expect(s.memory.summary).toBe('要約5');
  expect(s.memory.turnCount).toBe(5);
  await expect(page.getByTestId('msg-user')).toHaveCount(3);
  await expect(page.getByTestId('chat-summary')).toHaveText(/要約5/);
  for (const c of calls) expect(c.body.state.turns.length).toBeLessThanOrEqual(6);
  expect(JSON.stringify(calls[4].body)).not.toContain('"発言1"');
});

test('reload restores conversation and conditions; new consultation clears them', async ({ page }) => {
  await mockChat(page, (b) => ({ body: chatReply({ reply: '分野は決まりましたね。', input: { ...b.state.input, tracks: ['SEC'] }, changed: ['tracks'], summary: 'SEC に関心' }) }));
  await page.goto('/');
  await say(page, 'セキュリティを学びたい');
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/分野は決まりました/);
  await page.reload();
  await expect(page.getByTestId('msg-user')).toHaveText(/セキュリティを学びたい/);
  await expect(page.getByTestId('chat-summary')).toHaveText(/SEC に関心/);
  await openForm(page);
  await expect(page.getByTestId('chip-SEC')).toHaveAttribute('aria-pressed', 'true');
  // confirm first, cancel keeps everything
  await page.getByTestId('chat-new').click();
  await expect(page.getByTestId('chat-confirm')).toBeVisible();
  await page.getByTestId('chat-new-cancel').click();
  await expect(page.getByTestId('msg-user')).toHaveCount(1);
  await page.getByTestId('chat-new').click();
  await page.getByTestId('chat-new-ok').click();
  await expect(page.getByTestId('msg-user')).toHaveCount(0);
  await expect(page.getByTestId('msg-greeting')).toBeVisible();
  await expect(page.getByTestId('chip-SEC')).toHaveAttribute('aria-pressed', 'false');
  expect(await stored(page).then((s) => s?.memory?.turns?.length ?? 0)).toBe(0);
  await page.reload();
  await expect(page.getByTestId('msg-user')).toHaveCount(0);
  // the memory lives in sessionStorage only
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('picker')))).toEqual([]);
});

test('corrupt session data is ignored', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('reinvent-picker:session:v1', '{"memory":{"turns":"x"},"input":{"tracks":["ZZZ"]}}'));
  await page.goto('/');
  await expect(page.getByTestId('msg-greeting')).toBeVisible();
});

test('errors: rate limit and server failure keep the text and offer a retry', async ({ page }) => {
  const calls = await mockChat(page, (_b, n) => (n === 1 ? { status: 429, body: { error: 'rate_limited', message: 'リクエストが多すぎます。', retryAfterSec: 120 } } : { body: chatReply() }));
  await page.goto('/');
  await say(page, '再送のテスト');
  await expect(page.getByTestId('chat-error')).toContainText('リクエストが多すぎます');
  await expect(page.getByTestId('chat-input')).toHaveValue('再送のテスト');
  await expect(page.getByTestId('msg-user')).toHaveCount(0);
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('msg-user')).toHaveCount(1);
  await expect(page.getByTestId('chat-error')).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('fallback reply is labelled and the form still recommends', async ({ page }) => {
  const reco = await mockReco(page);
  await mockChat(page, () => ({ body: chatReply({ mode: 'fallback', reply: '簡易モードで答えています。まず分野を教えてください。' }) }));
  await page.goto('/');
  await say(page, 'こんにちは');
  await expect(page.getByTestId('chat-fallback')).toBeVisible();
  await page.getByTestId('chat-recommend').click();
  await expect(page.getByTestId('results')).toBeVisible();
  expect(reco).toHaveLength(1);
});

test('HTML round trip restores the chat and the next request carries summary and turns', async ({ page, browser }) => {
  await mockReco(page);
  await mockChat(page, (b) => ({ body: chatReply({ reply: '了解しました。', input: { ...b.state.input, tracks: ['AIM'] }, changed: ['tracks'], summary: 'AIM に関心 (要約)' }) }));
  await page.goto('/');
  await say(page, 'AI を学びたい');
  await expect(page.getByTestId('msg-assistant').last()).toHaveText(/了解しました/);
  await page.getByTestId('chat-recommend').click();
  await expect(page.getByTestId('results')).toBeVisible();
  await expect(page.getByTestId('html-note')).toContainText('チャットの内容');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-html').click()]);
  const path = join(OUT, 'chat-export.html');
  await dl.saveAs(path);
  const html = readFileSync(path, 'utf8');
  const st = JSON.parse(/<script type="application\/json" id="picker-state">([\s\S]*?)<\/script>/.exec(html)![1]);
  expect(st.chat.summary).toBe('AIM に関心 (要約)');
  expect(st.chat.turns.map((t: any) => t.text)).toEqual(['AI を学びたい', '了解しました。']);
  expect(html).toContain('AI を学びたい');

  // fresh tab (new sessionStorage): import, then continue the talk
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP' });
  const p2 = await ctx.newPage();
  await mockReco(p2);
  const calls = await mockChat(p2, (b) => ({ body: chatReply({ input: b.state.input }) }));
  await p2.goto('/');
  await expect(p2.getByTestId('msg-user')).toHaveCount(0);
  await p2.getByTestId('import-file').setInputFiles(path);
  await expect(p2.getByTestId('import-success')).toBeVisible();
  await expect(p2.getByTestId('msg-user')).toHaveText(/AI を学びたい/);
  await expect(p2.getByTestId('chat-summary')).toHaveText(/AIM に関心/);
  await say(p2, '続きをお願いします');
  await expect(p2.getByTestId('msg-user')).toHaveCount(2);
  expect(calls[0].body.state.summary).toBe('AIM に関心 (要約)');
  expect(calls[0].body.state.turns.map((t: any) => t.text)).toEqual(['AI を学びたい', '了解しました。']);
  expect(calls[0].body.state.input.tracks).toEqual(['AIM']);
  expect(calls[0].body.state.turnCount).toBe(1);
  await ctx.close();
});
