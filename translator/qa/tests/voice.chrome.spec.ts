import { expect, test } from '@playwright/test';
import { goTab, storeCount } from './helpers';
import { command, openVoice, watchAws } from './voiceKit';

// US58 + US66 with Chrome's own fake capture device (project voice-chrome: voice-memo.wav, looped by
// Chrome). No fakeVoice() here: this is the same getUserMedia path a real mic takes.
test('US58/US66 メモを保存: re:Translate を別タブで開いたまま保存でき、メモタブに出る', async ({ context }) => {
  test.setTimeout(180_000);
  const main = await context.newPage();
  await main.goto('/');
  await goTab(main, 'memo');
  const voice = await context.newPage();
  const net = watchAws(voice);
  await openVoice(voice);

  const turn = await command(voice, net, [], 'saveMemo (Chrome fake capture)');
  console.log('[US58]', turn);
  expect(turn).toContain('メモを保存');
  expect(turn).toContain('メモに保存しました');
  expect(turn).toMatch(/AgentCore|エージェントコア|エージェント コア/i);
  await expect.poll(() => storeCount(voice, 'entries')).toBe(1);

  // The main app, open the whole time in the other tab, reads it after a reload (no "他のタブ" error).
  await main.reload();
  await goTab(main, 'memo');
  // The memo tab reopens the current memo, or shows the list first.
  await expect(main.getByTestId('memo-entry').or(main.getByTestId('memo-row')).first()).toBeVisible();
  if (await main.getByTestId('memo-row').count()) await main.getByTestId('memo-row').first().click();
  await expect(main.getByTestId('memo-entry').first().getByLabel('メモ')).toHaveValue(/新機能が発表された/);
  await expect(main.getByText(/他のタブが/)).toHaveCount(0);

  // And re:Voice keeps writing while the main app has the database open.
  const turn2 = await command(voice, net, [], 'saveMemo (2nd, Chrome fake capture)');
  expect(turn2).toContain('メモに保存しました');
  await expect.poll(() => storeCount(main, 'entries')).toBe(2);
  await expect(voice.getByText(/他のタブが/)).toHaveCount(0);
});
