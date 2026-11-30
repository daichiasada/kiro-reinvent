import { expect, test, type Page } from '@playwright/test';
import { checkLayout, goTab, shot, storeCount } from './helpers';
import { command, fakeVoice, nextTurn, openVoice, say, watchAws } from './voiceKit';

// US112-US114: re:Voice の音声操作と翻訳モードが、メインアプリのタイムラインに 1 項目ずつ残る。
// The voice app and the main app share one origin, so the oplog written by /voice/ is read by / in the same context.

const filterUsage = (page: Page) => goTab(page, 'timeline');

test('US112 音声操作を 2 回すると、タイムラインに「音声操作 2 件」が 1 項目で出て、開くと 1 件ずつ見える', async ({ page, context }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-next', 'voice-memo']);
  const net = watchAws(page);
  await openVoice(page);
  await command(page, net, ['voice-next'], 'oplog-next');
  await command(page, net, ['voice-memo'], 'oplog-memo');

  const main = await context.newPage();
  await main.goto('/');
  await filterUsage(main);
  await main.getByTestId('tl-filter-voice').click();
  const g = main.getByTestId('tl-item').filter({ hasText: '音声操作 2 件' });
  await expect(g).toHaveCount(1);
  await g.getByRole('button').first().click();
  const cmds = main.getByTestId('tl-op-cmd');
  await expect(cmds).toHaveCount(2);
  await expect(main.getByTestId('tl-op-voice')).toContainText('次のセッション');
  await expect(main.getByTestId('tl-op-voice')).toContainText('メモを保存');
  await expect(main.getByTestId('tl-op-open-memo')).toBeVisible(); // the saved memo is linked, not duplicated
  await shot(main, 'op07-real-voice');
  await checkLayout(main, 'op-real-voice');
});

test('US113 翻訳モードは 1 回の利用が 1 項目で、速さとイヤホンが残り、同じ会話が二重に出ない', async ({ page, context }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => localStorage.setItem('voiceEarphone', 'on'));
  await fakeVoice(page, ['voice-translate', 'voice-en']);
  watchAws(page);
  await openVoice(page);
  await say(page, 'voice-translate', 'voice-en');
  await page.getByTestId('voice-mic').click();
  expect(await nextTurn(page, 0)).toContain('翻訳を開始');
  await expect(page.getByTestId('voice-translate-lines')).toContainText(/基調講演|キーノート/, { timeout: 60_000 });
  await page.getByTestId('voice-translate-stop').click();

  const main = await context.newPage();
  await main.goto('/');
  await goTab(main, 'timeline');
  await main.getByTestId('tl-filter-usage').click();
  const tr = main.getByTestId('tl-item').filter({ hasText: '翻訳モード' });
  await expect(tr).toHaveCount(1);
  await expect(tr).toContainText('イヤホンあり');
  await expect(tr).toContainText('バランス');
  await main.getByTestId('tl-filter-conv').click();
  await expect(main.getByTestId('tl-item')).toHaveCount(0); // the conversation of this run is folded into the translate item
  expect(await storeCount(main, 'convSessions'), 'the conversation is still saved in the 会話 history').toBeGreaterThan(0);
});

test('US114 2 つのタブ (メインアプリと re:Voice) が同時に記録しても、どちらの記録も残る。記録の DB が壊れても音声操作は動く', async ({ page, context }) => {
  test.setTimeout(240_000);
  await fakeVoice(page, ['voice-next']);
  const net = watchAws(page);
  await openVoice(page);

  // Main app tab runs captions at the same time (its own recorder writes to the same database).
  const main = await context.newPage();
  await main.goto('/');
  await goTab(main, 'subs');
  await main.getByTestId('cap-toggle').click();
  await expect(main.locator('.status')).toHaveText(/LIVE|接続中/);
  await command(page, net, ['voice-next'], 'oplog-two-tabs');
  await main.getByTestId('cap-toggle').click();
  await expect(main.locator('.status')).toHaveText('停止中');
  await goTab(main, 'timeline');
  await main.getByTestId('tl-filter-usage').click();
  await expect(main.getByTestId('tl-item').filter({ hasText: '字幕で聞いた' })).toHaveCount(1);
  await main.getByTestId('tl-filter-voice').click();
  await expect(main.getByTestId('tl-item').filter({ hasText: '音声操作 1 件' })).toHaveCount(1);

  // A broken oplog database in re:Voice: the command still works (turn shown, spoken) and nothing throws.
  const broken = await context.newPage();
  const errors: string[] = [];
  broken.on('pageerror', (e) => errors.push(e.message));
  await broken.addInitScript(() => {
    const orig = indexedDB.open.bind(indexedDB);
    indexedDB.open = ((name: string, v?: number) => {
      if (name === 'retranslate-oplog') throw new DOMException('qa: broken', 'InvalidStateError');
      return orig(name, v);
    }) as typeof indexedDB.open;
  });
  await fakeVoice(broken, ['voice-next']);
  const net2 = watchAws(broken);
  await openVoice(broken);
  const turn = await command(broken, net2, ['voice-next'], 'oplog-broken');
  expect(turn).toContain('次のセッション');
  expect(errors).toEqual([]);
});
