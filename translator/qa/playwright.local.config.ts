// Runs the suite against a local `vite preview` of web/dist. Needs web/dist/config.json copied from the deployed app
// (remove it before deploying). Usage: npx playwright test -c playwright.local.config.ts <spec>
import base from './playwright.config';
import { defineConfig } from '@playwright/test';

const PORT = 4173;
export default defineConfig({
  ...base,
  use: { ...base.use, baseURL: `http://localhost:${PORT}` },
  webServer: { command: `npx vite preview --strictPort --port ${PORT}`, cwd: '../web', url: `http://localhost:${PORT}/config.json`, reuseExistingServer: true, timeout: 60_000 },
});
