import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkLayout, goTab, liveTracks, shot, trackMedia } from './helpers';

const photo = path.join(import.meta.dirname, '../media/menu.png');

// US11: dictate Japanese memos, attach photos, generate and export a report.
test('US11 voice memo + photo → AI report → export', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'memo');
  await expect(page.getByText(/スマホの中だけに保存/)).toBeVisible();
  await checkLayout(page, 'memo-list-empty');

  await page.getByTestId('memo-new').click();
  await expect(page.getByLabel('レポート名')).toHaveValue(/re:Invent メモ/);
  await page.getByLabel('レポート名').fill('基調講演メモ');
  await page.getByLabel('レポート名').blur();

  // Dictation: live partial → draft → saved memo.
  await page.getByTestId('memo-mic').click();
  await expect(page.getByText(/録音中/)).toBeVisible();
  await expect(page.getByLabel('下書き')).toHaveValue(/基調講演|会場/, { timeout: 30_000 });
  await shot(page, '13-memo-recording');
  await page.getByTestId('memo-mic').click();
  await expect(page.getByRole('textbox', { name: 'メモ', exact: true }).first()).toHaveValue(/基調講演|会場/);
  await expect.poll(() => liveTracks(page)).toEqual([]);

  // Typed memo via the draft box is not available while idle; edit the saved memo instead.
  const memo = page.getByRole('textbox', { name: 'メモ', exact: true }).first();
  await memo.fill('基調講演は Venetian の Hall D。AgentCore の新機能が発表された。');
  await memo.blur();

  // Photo from gallery.
  await page.locator('input[type=file]:not([capture])').setInputFiles(photo);
  await expect(page.getByText('写真を 1 枚追加しました').first()).toBeVisible();
  await expect(page.locator('.entry-photo')).toBeVisible();
  await page.getByLabel('写真の説明').fill('会場近くのカフェのメニュー');
  await page.getByLabel('写真の説明').blur();
  await checkLayout(page, 'memo-detail');
  await shot(page, '14-memo-detail');

  // Generate report. The 「写真を 1 枚追加しました」 toast sits over the bottom bar, where the mouse was left by the mic click;
  // a toast pauses its auto-hide while hovered, so move the mouse off and let it go before clicking under it.
  await page.mouse.move(1, 1);
  await expect(page.getByText('写真を 1 枚追加しました')).toHaveCount(0, { timeout: 20_000 });
  await page.getByTestId('memo-report').click();
  const sheet = page.getByTestId('memo-sheet');
  await expect(sheet.locator('.md h1')).toBeVisible({ timeout: 60_000 });
  await expect(sheet.getByTestId('memo-save-html')).toBeVisible({ timeout: 90_000 });
  const md = await sheet.locator('.md').innerText();
  expect(md).toMatch(/概要/);
  expect(md).toMatch(/AgentCore/);
  // Regression: the model must not invent a year (it once wrote "re:Invent 2023").
  const thisYear = String(new Date().getFullYear());
  for (const y of md.match(/20\d\d/g) ?? []) expect.soft(y, 'year in report').toBe(thisYear);
  expect.soft(md, 'raw markdown symbols rendered').not.toMatch(/^#|\*\*/m);
  await shot(page, '15-memo-report');

  // Export: self-contained HTML with the photo embedded.
  const dl = page.waitForEvent('download');
  await sheet.getByTestId('memo-save-html').click();
  const file = await (await dl).path();
  const html = readFileSync(file, 'utf8');
  expect(html).toContain('<h1>');
  expect(html).toContain('data:image/jpeg;base64');
  expect(html).toContain('会場近くのカフェのメニュー');
  expect((await dl).suggestedFilename()).toBe('基調講演メモ.html');

  // Share (falls back to clipboard where the share sheet is unavailable).
  await sheet.getByTestId('memo-share').click();
  await expect(page.getByText(/共有しました|コピーしました/).first()).toBeVisible();

  // Data survives a reload and the list shows a summary.
  await page.keyboard.press('Escape');
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByLabel('レポート名')).toHaveValue('基調講演メモ');
  await page.getByTestId('memo-back').click();
  await expect(page.getByTestId('memo-row').first()).toContainText(/メモ 1 ・ 写真 1/);
  await expect(page.getByTestId('memo-row').first()).toContainText(/レポート済/);
  await checkLayout(page, 'memo-list');
  await shot(page, '16-memo-list');
});

// Issue #2: a reload or a back navigation while 話してメモ is recording (or right after, before メモに追加) must not
// lose what was said. The draft is kept outside IndexedDB (localStorage) and restored on return.
test('US139 録音中にリロードしても下書きが復元され、メモに追加できる', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();

  await page.getByTestId('memo-mic').click();
  await expect(page.getByText(/録音中/)).toBeVisible();
  await expect(page.getByLabel('下書き')).toHaveValue(/基調講演|会場/, { timeout: 30_000 });
  const spoken = await page.getByLabel('下書き').inputValue();
  expect(spoken.length).toBeGreaterThan(0);

  // Reload mid-recording: the mic session itself is gone (it is per-page), but the dictated text is not.
  // getCurrentReportId (localStorage) reopens the same report automatically, the way it does for any report.
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByRole('region', { name: 'Notifications' }).getByText('前回の下書きを復元しました')).toBeVisible();
  await expect(page.getByLabel('下書き')).toHaveValue(spoken);
  await shot(page, '17-memo-draft-recovered');

  // The recovered draft behaves like any draft: it can still be committed as a memo.
  await page.getByTestId('memo-add-draft').click();
  await expect(page.getByRole('textbox', { name: 'メモ', exact: true }).first()).toHaveValue(spoken);
  await expect(page.getByLabel('下書き')).toHaveCount(0);

  // Once committed, nothing is left to recover.
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByRole('region', { name: 'Notifications' }).getByText('前回の下書きを復元しました')).toHaveCount(0);
});

test('US139b 録音中に一覧へ戻っても下書きは消えない (停止ボタンを押さずに画面を離れた場合)', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();

  await page.getByTestId('memo-mic').click();
  await expect(page.getByText(/録音中/)).toBeVisible();
  await expect(page.getByLabel('下書き')).toHaveValue(/基調講演|会場/, { timeout: 30_000 });
  const spoken = await page.getByLabel('下書き').inputValue();

  // 一覧に戻る without stopping the mic first: the view unmounts mid-recording, same risk as a reload.
  await page.getByTestId('memo-back').click();
  await goTab(page, 'memo'); // currentReportId was cleared by 一覧に戻る; reopen the report from the list
  await page.getByTestId('memo-row').first().click();
  await expect(page.getByRole('region', { name: 'Notifications' }).getByText('前回の下書きを復元しました')).toBeVisible();
  await expect(page.getByLabel('下書き')).toHaveValue(spoken);
});

// Issue #11: a memo can be typed without touching the mic at all.
test('US151 マイクを使わずに、文字を入力してメモを追加できる', async ({ page }) => {
  await trackMedia(page);
  const sockets: string[] = [];
  page.on('websocket', (ws) => sockets.push(ws.url()));
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await expect(page.getByLabel('下書き')).toHaveCount(0);

  await page.getByTestId('memo-text').click();
  await expect(page.getByTestId('memo-draft')).toBeVisible();
  // Focused right away, so typing needs no extra tap; nothing to add yet.
  await expect(page.getByLabel('下書き')).toBeFocused();
  await expect(page.getByTestId('memo-add-draft')).toHaveCount(0);
  await checkLayout(page, 'memo-text-entry');
  await shot(page, '18-memo-text-entry');

  await page.keyboard.type('Hall D の入口は 2 階。AgentCore のセッションは 14 時から。');
  await page.getByTestId('memo-add-draft').click();
  await expect(page.getByRole('textbox', { name: 'メモ', exact: true }).first()).toHaveValue('Hall D の入口は 2 階。AgentCore のセッションは 14 時から。');
  await expect(page.getByLabel('下書き')).toHaveCount(0);

  // The saved entry is plain text and survives a reload; the empty box can be dismissed without saving.
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByRole('textbox', { name: 'メモ', exact: true }).first()).toHaveValue(/AgentCore/);
  await page.getByTestId('memo-text').click();
  await page.getByTestId('memo-text-close').click();
  await expect(page.getByLabel('下書き')).toHaveCount(0);
  await expect(page.getByTestId('memo-entry')).toHaveCount(1);

  // No microphone was opened and no Transcribe connection was made.
  expect(await liveTracks(page)).toEqual([]);
  expect(sockets.filter((u) => /transcribe/i.test(u))).toEqual([]);
});

// Issue #12: a photo's caption can be dictated, not only typed.
test('US152 写真の説明を音声で入力できる (打ち込みも従来どおり)', async ({ page }) => {
  await trackMedia(page);
  await page.goto('/');
  await goTab(page, 'memo');
  await page.getByTestId('memo-new').click();
  await page.locator('input[type=file]:not([capture])').setInputFiles(photo);
  await expect(page.locator('.entry-photo')).toBeVisible();
  const caption = page.getByRole('textbox', { name: '写真の説明', exact: true });
  const mic = page.getByTestId('caption-mic');

  // Typed caption is unchanged.
  await caption.fill('手で打った説明');
  await caption.blur();
  await expect(caption).toHaveValue('手で打った説明');

  // Dictate: the main memo mic is locked while the caption mic runs.
  await mic.click();
  await expect(page.getByTestId('memo-mic')).toBeDisabled();
  await expect(caption).toHaveValue(/手で打った説明。.*(基調講演|会場)/, { timeout: 30_000 });
  await checkLayout(page, 'memo-caption-mic');
  await shot(page, '19-memo-caption-mic');
  await mic.click();
  await expect(page.getByTestId('memo-mic')).toBeEnabled();
  await expect.poll(() => liveTracks(page)).toEqual([]);
  const saved = await caption.inputValue();
  expect(saved).toMatch(/基調講演|会場/);

  // Saved: survives a reload. No memo entry was created by the dictation.
  await page.reload();
  await goTab(page, 'memo');
  await expect(page.getByRole('textbox', { name: '写真の説明', exact: true })).toHaveValue(saved);
  await expect(page.getByTestId('memo-entry')).toHaveCount(1);

  // The main mic locks the caption mic.
  await page.getByTestId('memo-mic').click();
  await expect(page.getByTestId('caption-mic')).toBeDisabled();
  await page.getByTestId('memo-mic').click();
});
