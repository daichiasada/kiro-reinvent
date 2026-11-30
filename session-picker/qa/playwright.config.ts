import { defineConfig } from '@playwright/test';

// Desktop 1280x800, ja-JP, no auth. Run: FONTCONFIG_FILE=/projects/sandbox/.scratch/fonts.conf APP_URL=<url> npx playwright test
// The live API allows 10 requests per 10 minutes per IP (60 per day). tests/pace.ts waits for a fresh window when needed,
// so a full run takes up to about 15 minutes and uses about 12 requests (4 model calls).
// LOCAL_PREVIEW=1 serves ../web/dist with vite preview for specs that mock the API (layout.spec.ts). Build web first.
const local = process.env.LOCAL_PREVIEW === '1';
export default defineConfig({
  webServer: local ? { command: 'npx vite preview --strictPort --port 4173', cwd: '../web', url: 'http://127.0.0.1:4173', reuseExistingServer: true } : undefined,
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.APP_URL ?? (local ? 'http://127.0.0.1:4173' : 'https://du49klbfqbxx7.cloudfront.net'),
    viewport: { width: 1280, height: 800 },
    locale: 'ja-JP',
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
