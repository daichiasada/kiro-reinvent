import { expect, test as setup } from '@playwright/test';
import { shot } from './helpers';

// US1: sign in with an admin-provisioned account.
setup('US1 sign in', async ({ page }) => {
  const email = process.env.QA_EMAIL!;
  const password = process.env.QA_PASSWORD!;
  expect(email && password, 'QA_EMAIL / QA_PASSWORD env vars').toBeTruthy();

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'サインイン' })).toBeVisible();
  // No self sign-up tab should be offered.
  await expect(page.getByRole('tab', { name: /アカウントを作成|Create Account/ })).toHaveCount(0);
  await shot(page, '01-signin');

  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'サインイン' }).click();

  await expect(page.getByTestId('nav-conv')).toBeVisible();
  await expect(page.getByTestId('conv-btn-me')).toContainText('自分が話す (日本語)');
  await shot(page, '02-conversation-empty');
  await page.context().storageState({ path: '.auth/state.json' });
});
