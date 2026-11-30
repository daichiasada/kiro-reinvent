import { expect, test } from '@playwright/test';

// US10 (runs last: signing out revokes the shared session tokens).
test('US10 sign out returns to the sign-in screen', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-more').click();
  await page.getByTestId('nav-signout').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'サインアウト' }).click();
  await expect(page.getByRole('button', { name: 'サインイン' })).toBeVisible();
});
