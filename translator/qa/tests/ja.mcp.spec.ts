import { execFileSync } from 'node:child_process';
import { expect, type Page, test } from '@playwright/test';
import { checkLayout, goTab, shot } from './helpers';

// AIツール(MCP)用のトークン: データ管理で発行し、1 度だけ表示する。表には SHA-256 だけが残り、取り消すと使えなくなる。
// この試験は MCP のスタック (McpTokenTable, McpFn) をデプロイした後で動く。
const BASE = process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const SIZES = [
  { name: '412x915', width: 412, height: 915, desktop: false },
  { name: '1280x800', width: 1280, height: 800, desktop: true },
];
const TITLE = 'AIツール(MCP)用のトークンを発行';

const aws = (...a: string[]) => execFileSync('aws', [...a, '--region', 'us-west-2'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const cfg = async () => (await (await fetch(`${BASE}/config.json`)).json()) as { mcpTable: string; mcpUrl: string };
/** Reads the stored rows with a label straight from DynamoDB (uses the AWS CLI credentials of the test runner). */
const rowsByLabel = async (label: string) => {
  const out = aws('dynamodb', 'scan', '--table-name', (await cfg()).mcpTable, '--filter-expression', 'label = :l', '--expression-attribute-values', JSON.stringify({ ':l': { S: label } }), '--output', 'json');
  return (JSON.parse(out).Items ?? []) as Record<string, Record<string, string>>[];
};
const deleteRows = async (label: string) => {
  for (const r of await rowsByLabel(label)) aws('dynamodb', 'delete-item', '--table-name', (await cfg()).mcpTable, '--key', JSON.stringify({ pk: r.pk, sk: r.sk }));
};
const mcpStatus = async (token: string) =>
  (await fetch((await cfg()).mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } } }),
  })).status;

async function openData(page: Page, desktop: boolean) {
  await page.goto('/');
  if (desktop) await page.getByTestId('nav-data').click();
  else await goTab(page, 'data');
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
}

for (const s of SIZES) {
  test.describe(s.name, () => {
    test.use(s.desktop ? { viewport: { width: s.width, height: s.height }, isMobile: false, hasTouch: false, userAgent: DESKTOP_UA } : { viewport: { width: s.width, height: s.height } });
    const label = `qa-mcp-${s.name}`;
    test.afterEach(() => deleteRows(label));

    test(`US272 ${s.name} AIツール用のトークンを発行すると 1 度だけ表示され、開き直すと二度と見られない`, async ({ page }) => {
      await openData(page, s.desktop);
      await page.getByTestId('mcp-label').fill(label);
      await page.getByTestId('mcp-mint').click();
      const fresh = page.getByTestId('mcp-fresh');
      await expect(fresh).toBeVisible();
      const token = (await fresh.getByTestId('mcp-token').textContent())!.match(/rtm_[A-Za-z0-9_-]{43}/)![0];
      await expect(fresh.getByTestId('mcp-kiro')).toContainText('"mcpServers"');
      await expect(fresh.getByTestId('mcp-kiro')).toContainText(`Bearer ${token}`);
      await expect(fresh.getByTestId('mcp-claude')).toContainText('claude mcp add --transport http retranslate');
      await expect(fresh.getByTestId('mcp-claude')).toContainText('--header "Authorization: Bearer ');
      await shot(page, `272-mcp-fresh-${s.name}`);

      await page.reload();
      if (s.desktop) await page.getByTestId('nav-data').click();
      else await goTab(page, 'data');
      await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
      await expect(page.getByTestId('mcp-fresh')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(token);
      // Never kept in the browser.
      const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
      expect(stored).not.toContain(token);
    });

    test(`US273 ${s.name} 発行したトークンが一覧に出て、使うと最終利用が付き、取り消すと使えなくなる`, async ({ page }) => {
      await openData(page, s.desktop);
      await page.getByTestId('mcp-label').fill(label);
      await page.getByTestId('mcp-mint').click();
      const token = (await page.getByTestId('mcp-token').textContent())!.match(/rtm_[A-Za-z0-9_-]{43}/)![0];
      const row = page.getByTestId('mcp-row').filter({ hasText: label });
      await expect(row).toBeVisible();
      await expect(row).toContainText('発行');
      await expect(row).toContainText('まで');
      await expect(row).toContainText('未使用');

      expect(await mcpStatus(token)).toBe(200);
      await page.reload();
      if (s.desktop) await page.getByTestId('nav-data').click();
      else await goTab(page, 'data');
      await expect(page.getByTestId('mcp-row').filter({ hasText: label })).toContainText('最終利用');

      await page.getByTestId('mcp-row').filter({ hasText: label }).getByTestId('mcp-revoke').click();
      const dlg = page.getByRole('alertdialog');
      await expect(dlg).toContainText(`「${label}」を取り消しますか?`);
      await dlg.getByRole('button', { name: 'キャンセル' }).click();
      await expect(row).toBeVisible();
      await page.getByTestId('mcp-row').filter({ hasText: label }).getByTestId('mcp-revoke').click();
      await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
      await expect(page.getByTestId('mcp-row').filter({ hasText: label })).toHaveCount(0);
      expect(await rowsByLabel(label)).toHaveLength(0);
      expect(await mcpStatus(token)).toBe(401);
    });

    test(`US274 ${s.name} DynamoDB の行には SHA-256 だけがあり、生のトークンはどこにも無い`, async ({ page }) => {
      await openData(page, s.desktop);
      await page.getByTestId('mcp-label').fill(label);
      await page.getByTestId('mcp-mint').click();
      const token = (await page.getByTestId('mcp-token').textContent())!.match(/rtm_[A-Za-z0-9_-]{43}/)![0];
      await expect(page.getByTestId('mcp-row').filter({ hasText: label })).toBeVisible();
      const rows = await rowsByLabel(label);
      expect(rows).toHaveLength(1);
      const raw = JSON.stringify(rows[0]);
      expect(raw).not.toContain(token);
      expect(raw).not.toContain('rtm_');
      expect(rows[0].hash.S).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0].hash.S).toBe((await import('node:crypto')).createHash('sha256').update(token).digest('hex'));
      expect(Object.keys(rows[0]).sort()).toEqual(['createdAt', 'expiresAt', 'hash', 'label', 'pk', 'sk']);
      expect(rows[0].createdAt.N).toBeTruthy();
    });

    test(`US275 ${s.name} 読み取れる範囲の注意が出て、横にはみ出さず、ボタンが押しやすい`, async ({ page }) => {
      await openData(page, s.desktop);
      await expect(page.getByText('読めるのは最後にとったクラウドバックアップだけ')).toBeVisible();
      await expect(page.getByText('古いことがあります')).toBeVisible();
      await expect(page.getByText('非表示の項目も含みます')).toBeVisible();
      await expect(page.getByText('画像そのものは返しません')).toBeVisible();
      await expect(page.getByText('Enterprise のサブスクリプション')).toBeVisible();
      await page.getByTestId('mcp-label').fill(label);
      await page.getByTestId('mcp-mint').click();
      await expect(page.getByTestId('mcp-fresh')).toBeVisible();
      await expect(page.getByTestId('mcp-row').filter({ hasText: label })).toBeVisible();
      await shot(page, `275-mcp-layout-${s.name}`);
      await checkLayout(page, `mcp-${s.name}`, { tabbar: !s.desktop });
    });
  });
}
