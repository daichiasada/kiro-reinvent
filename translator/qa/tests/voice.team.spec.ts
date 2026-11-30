import { devices, expect, test } from '@playwright/test';
import { goTab } from './helpers';
import { command, fakeVoice, openVoice, say, watchAws } from './voiceKit';

// US59: "同僚はどこ?" reads the team positions (same DynamoDB table as the main app's 位置 tab).
// Colleague A shares a position at the Venetian in the main app; B asks in re:Voice.
const VENETIAN = { latitude: 36.12117, longitude: -115.16965, accuracy: 10 };
const nameA = () => process.env.QA_EMAIL_A!.split('@')[0].split('+')[0];

test('US59 同僚はどこ: 位置を共有している同僚の会場を読み上げる', async ({ browser }) => {
  test.setTimeout(180_000);
  // Contexts made here inherit the project's storageState (the main QA user): start both signed out.
  const signedOut = { cookies: [], origins: [] };
  const ctxA = await browser.newContext({ ...devices['Pixel 7'], storageState: signedOut, locale: 'ja-JP', geolocation: VENETIAN, permissions: ['geolocation'] });
  const ctxB = await browser.newContext({ ...devices['Pixel 7'], storageState: signedOut, locale: 'ja-JP', permissions: ['microphone'] });
  try {
    const A = await ctxA.newPage();
    A.on('dialog', (d) => d.accept());
    await A.goto('/');
    await A.getByLabel('メールアドレス').fill(process.env.QA_EMAIL_A!);
    await A.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD_A!);
    await A.getByRole('button', { name: 'サインイン' }).click();
    await goTab(A, 'map');
    await A.getByRole('switch', { name: '位置を共有する' }).click();
    await expect(A.getByTestId('team-handle')).toContainText(/位置を共有中 .*Venetian/, { timeout: 30_000 });

    const B = await ctxB.newPage();
    await fakeVoice(B, ['voice-colleague']);
    const net = watchAws(B);
    await B.goto('/voice/');
    await B.getByLabel('メールアドレス').fill(process.env.QA_EMAIL_B!);
    await B.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD_B!);
    await B.getByRole('button', { name: 'サインイン' }).click();
    await expect(B.getByTestId('voice-state')).toBeVisible({ timeout: 30_000 }); // signed in before openVoice reloads
    await openVoice(B);
    const turn = await command(B, net, ['voice-colleague'], 'whereColleague');
    console.log('[US59]', turn);
    expect(turn).toContain('同僚の位置');
    expect(turn).toContain(`${nameA()}さんは Venetian`);
    expect(net.polly.at(-1)!.text).toContain(`${nameA()}さんは Venetian`);

    // A stops sharing and deletes their own history again (the team panel starts collapsed while sharing).
    const open = A.getByRole('button', { name: 'パネルを開く' });
    if (await open.isVisible()) await open.click();
    await A.getByRole('switch', { name: '共有を止める' }).click();
    await expect(A.getByText('位置の共有はオフ')).toBeVisible();
    await A.getByRole('button', { name: '自分の履歴を削除' }).click();
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

// Review v1 item 3: once はい is accepted, a press during the spoken 「サインアウトしました。」 only cuts the
// speech; the sign-out still happens. Uses its own login (QA user B), so the shared session of the other
// specs is not touched. The Polly request for the confirmation is held for 4 s so the press surely lands
// while it is being spoken.
test('US68 サインアウト: 「はい」のあと、確認の読み上げ中にボタンを押してもサインアウトは実行される', async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ ...devices['Pixel 7'], storageState: { cookies: [], origins: [] }, locale: 'ja-JP', permissions: ['microphone'] });
  try {
    const page = await ctx.newPage();
    await fakeVoice(page, ['voice-signout', 'voice-yes']);
    const net = watchAws(page);
    let held = false;
    await page.route(/polly\.us-west-2\.amazonaws\.com\/v1\/speech/, async (r) => {
      if (JSON.parse(r.request().postData() ?? '{}').Text === 'サインアウトしました。') {
        held = true;
        await new Promise((res) => setTimeout(res, 4000));
      }
      await r.continue();
    });
    await page.goto('/voice/');
    await page.getByLabel('メールアドレス').fill(process.env.QA_EMAIL_B!);
    await page.getByLabel('パスワード', { exact: true }).fill(process.env.QA_PASSWORD_B!);
    await page.getByRole('button', { name: 'サインイン' }).click();
    await expect(page.getByTestId('voice-state')).toBeVisible({ timeout: 30_000 });
    await openVoice(page);

    await say(page, 'voice-signout', 'voice-yes');
    await page.getByTestId('voice-mic').click();
    await expect(page.getByTestId('voice-state')).toHaveAttribute('data-state', 'confirm', { timeout: 60_000 });
    await expect.poll(() => held, { timeout: 60_000 }).toBe(true);
    await expect(page.getByTestId('voice-state')).toHaveAttribute('data-state', 'speaking');
    await page.getByTestId('voice-mic').click(); // = cancel while speaking
    await expect(page.getByLabel('メールアドレス')).toBeVisible({ timeout: 30_000 });
    const tokens = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('CognitoIdentityServiceProvider') && /\.(accessToken|refreshToken)$/.test(k)));
    expect(tokens, 'no Cognito tokens left').toEqual([]);
    expect(net.polly.map((p) => p.text)).toContain('サインアウトしました。');
  } finally {
    await ctx.close();
  }
});
