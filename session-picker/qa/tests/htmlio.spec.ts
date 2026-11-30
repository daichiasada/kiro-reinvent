import { openForm } from './ui';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const __dirname = fileURLToPath(new URL('.', import.meta.url));
import { assertLayout } from './layoutAssert';

// HTML export and import (API mocked, no Bedrock). Run: cd web && npm run build; cd ../qa && LOCAL_PREVIEW=1 npx playwright test tests/htmlio.spec.ts
const events = JSON.parse(readFileSync(join(__dirname, '../../web/src/data/events.json'), 'utf8')).events as { id: string; code?: string; title: string; start: string; end: string; room?: string; venueId?: string }[];
const ja = JSON.parse(readFileSync(join(__dirname, '../../web/src/data/titlesJa.json'), 'utf8')) as Record<string, string>;
const picks = events.filter((e) => e.code && /^[A-Z]{3}3/.test(e.code) && e.start.startsWith('2026-12-01')).slice(0, 4);
const api = (e: (typeof picks)[number], reason: string, source = 'ai') => ({
  id: e.id, code: e.code, title: e.title, titleJa: ja[e.id] ?? e.title, start: e.start, end: e.end, room: e.room ?? '', venueId: e.venueId ?? '', track: 'AI', level: 3, format: 'ワークショップ', reason, source,
});
const body = {
  ok: true, mode: 'ai', fallbackReason: null, congested: false, cached: false, summary: '社内文書検索を中心に選びました', dropped: 0, inputHash: '0123456789abcdef',
  days: [{ date: '2026-12-01', items: [{ ...api(picks[0], '理由A'), alt: api(picks[1], '理由B', 'rule') }, api(picks[2], '理由C')] }],
};
const OUT = join(__dirname, '../test-results/htmlio');
mkdirSync(OUT, { recursive: true });

async function generate(page: Page) {
  await page.route('**/api/recommend', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('in-keywords').fill('Bedrock で社内文書検索');
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible();
}
async function saveHtml(page: Page): Promise<string> {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-html').click()]);
  const path = join(OUT, 'export.html');
  await dl.saveAs(path);
  return path;
}
const stateOf = (html: string) => JSON.parse(/<script type="application\/json" id="picker-state">([\s\S]*?)<\/script>/.exec(html)![1]);
const write = (name: string, text: string) => {
  const p = join(OUT, name);
  writeFileSync(p, text);
  return p;
};

test('export opens from file:// offline with scripts inert, then imports back to the same state', async ({ page, browser }) => {
  await generate(page);
  const file = await saveHtml(page);
  const html = readFileSync(file, 'utf8');

  // Offline file view: no network at all, no script runs, source links in the visible body, print CSS applies.
  const ctx = await browser.newContext({ offline: true, viewport: { width: 1280, height: 800 } });
  const v = await ctx.newPage();
  const requests: string[] = [];
  v.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url()); });
  const csp: string[] = [];
  v.on('console', (m) => csp.push(m.text()));
  await v.goto(pathToFileURL(file).href);
  await expect(v.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(v.getByRole('heading', { level: 3, name: ja[picks[0].id] ?? picks[0].title })).toBeVisible();
  const links = v.locator('main a[href^="https://registration.awsevents.com/"]');
  await expect(links).toHaveCount(3);
  for (const a of await links.all()) await expect(a).toBeVisible();
  await expect(links.first()).toHaveText(/\?search=/);
  expect(requests).toEqual([]);
  expect(await v.evaluate(() => document.querySelectorAll('script').length)).toBe(1);
  expect(await v.evaluate(() => [...document.querySelectorAll('link,img,iframe')].length)).toBe(0);
  expect(await v.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await v.screenshot({ path: join(OUT, 'export-screen.png'), fullPage: true });
  await v.emulateMedia({ media: 'print' });
  expect(await v.evaluate(() => getComputedStyle(document.querySelector('main')!).maxWidth)).toBe('none');
  await v.pdf({ path: join(OUT, 'export.pdf') });
  await ctx.close();

  // Import into a fresh page: same input and result.
  const fresh = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await fresh.route('**/api/recommend', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await fresh.goto('/');
  await openForm(fresh);
  await fresh.getByTestId('import-file').setInputFiles(file);
  await expect(fresh.getByTestId('import-success')).toBeVisible();
  await expect(fresh.getByTestId('in-keywords')).toHaveValue('Bedrock で社内文書検索');
  await expect(fresh.getByTestId('results')).toBeVisible();
  await expect(fresh.getByTestId('summary')).toHaveText(body.summary);
  await expect(fresh.getByTestId('cand1-2026-12-01-0')).toContainText(picks[0].title);
  await expect(fresh.getByTestId('cand1-2026-12-01-0')).toContainText('理由A');
  await expect(fresh.getByTestId('cand2-2026-12-01-0')).toContainText(picks[1].title);
  await expect(fresh.getByTestId('source-link')).toHaveCount(3);
  expect(await assertLayout(fresh)).toEqual([]);
  // Saving again gives the same state, and the form can regenerate.
  const again = await saveHtml(fresh);
  const a = stateOf(readFileSync(again, 'utf8'));
  const b = stateOf(html);
  delete a.createdAt;
  delete b.createdAt;
  expect(a).toEqual(b);
  expect(b.chat).toEqual({ turns: [], summary: '', turnCount: 0 });
  await fresh.getByTestId('submit').click();
  await expect(fresh.getByTestId('results')).toBeVisible();
  await fresh.close();
});

test('hostile, broken, huge and future files are handled safely', async ({ page }) => {
  await generate(page);
  const html = readFileSync(await saveHtml(page), 'utf8');
  const st = stateOf(html);
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
  const embed = (s: unknown) => html.replace(/(<script type="application\/json" id="picker-state">)[\s\S]*?(<\/script>)/, (_m, a, b) => a + JSON.stringify(s).replace(/</g, '\\u003c') + b);
  await page.goto('/');
  await openForm(page);
  const imp = (p: string) => page.getByTestId('import-file').setInputFiles(p);

  // script text in strings and a real script in the body of the file: nothing runs, nothing from the body is inserted
  const evil = { ...st, form: { ...st.form, keywords: '<script>alert(1)</script>"><img src=x onerror=alert(2)>' }, result: { ...st.result, summary: '<img src=x onerror=alert(3)>' } };
  await imp(write('evil.html', embed(evil).replace('<main>', '<main><script>alert(4)</script><img src=x onerror=alert(5)>')));
  await expect(page.getByTestId('import-success')).toBeVisible();
  await page.waitForTimeout(300);
  expect(dialogs).toEqual([]);
  const injected = page.locator('.workspace img, .workspace script, #chat-panel img, #chat-panel script');
  expect(await injected.count()).toBe(0);
  // negative control: the same locator does see an element inserted into the workspace
  await page.evaluate(() => { const i = document.createElement('img'); i.id = 'probe'; document.querySelector('.workspace')!.appendChild(i); });
  expect(await injected.count()).toBe(1);
  await page.evaluate(() => document.getElementById('probe')!.remove());

  // unknown code is ignored with a warning
  const unknown = JSON.parse(JSON.stringify(st));
  unknown.result.days[0].items[2].id = 'ZZZ999@2026-12-01T09:00';
  await imp(write('unknown.html', embed(unknown)));
  await expect(page.getByTestId('import-warning')).toContainText('1 件');
  await expect(page.getByTestId('source-link')).toHaveCount(2);

  // future version: warning, still restored
  await imp(write('future.html', embed({ ...st, version: 7, extra: { x: 1 } })));
  await expect(page.getByTestId('import-warning')).toContainText('新しい版');
  await expect(page.getByTestId('results')).toBeVisible();

  const errors: [string, string, RegExp][] = [
    ['tampered.html', embed({ ...st, input: { ...st.input, experience: 'root' } }), /入力条件/],
    ['proto.html', embed({ ...st, input: { ...st.input, perDay: '5' } }), /入力条件/],
    ['broken.html', html.replace(/(id="picker-state">)[\s\S]*?(<\/script>)/, '$1{"schema":$2'), /壊れて/],
    ['nostate.html', '<!doctype html><title>x</title><p>hello', /見つかりません/],
    ['wrongschema.html', embed({ schema: 'x', version: 1 }), /書き出した JSON または HTML ではありません/],
    ['huge.html', embed({ ...st, pad: 'x'.repeat(2_000_000) }), /大きすぎ/],
    ['bigstate.html', embed({ ...st, pad: 'x'.repeat(600_000) }), /大きすぎ/],
    ['dup.html', html.replace('</body>', html.match(/<script type="application\/json" id="picker-state">[\s\S]*?<\/script>/)![0] + '</body>'), /見つかりません/],
  ];
  for (const [name, text, re] of errors) {
    await imp(write(name, text));
    await expect(page.getByTestId('import-error'), name).toContainText(re);
    expect(await assertLayout(page), name).toEqual([]);
  }
  expect(dialogs).toEqual([]);
});

test('drag and drop imports a file', async ({ page }) => {
  await generate(page);
  const html = readFileSync(await saveHtml(page), 'utf8');
  await page.goto('/');
  await openForm(page);
  await expect(page.getByTestId('results')).toHaveCount(0);
  const dt = await page.evaluateHandle((h) => {
    const d = new DataTransfer();
    d.items.add(new File([h], 'dropped.html', { type: 'text/html' }));
    return d;
  }, html);
  await page.getByTestId('drop').dispatchEvent('dragover', { dataTransfer: dt });
  await expect(page.getByTestId('drop')).toHaveClass(/over/);
  await page.getByTestId('drop').dispatchEvent('drop', { dataTransfer: dt });
  await expect(page.getByTestId('import-success')).toBeVisible();
  await expect(page.getByTestId('in-keywords')).toHaveValue('Bedrock で社内文書検索');
  await expect(page.getByTestId('results')).toBeVisible();
  expect(await assertLayout(page)).toEqual([]);
});

test('JSON export works before results, re-imports, and bad JSON shows an error', async ({ page }) => {
  await page.route('**/api/recommend', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('in-keywords').fill('Bedrock で社内文書検索');
  // before any result
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()]);
  expect(dl.suggestedFilename()).toBe('reinvent2026-picker.json');
  const path = join(OUT, 'export.json');
  await dl.saveAs(path);
  const st = JSON.parse(readFileSync(path, 'utf8'));
  expect(st.schema).toBe('reinvent-picker-state');
  expect(st.result).toBeNull();
  expect(JSON.stringify(st.input)).toContain('Bedrock');

  // with a result
  await page.getByTestId('submit').click();
  await expect(page.getByTestId('results')).toBeVisible();
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()]);
  const path2 = join(OUT, 'export-result.json');
  await dl2.saveAs(path2);
  expect(JSON.parse(readFileSync(path2, 'utf8')).result.days.length).toBe(1);

  // import into a fresh page
  await page.goto('/');
  await openForm(page);
  await page.getByTestId('import-file').setInputFiles(path2);
  await expect(page.getByTestId('import-success')).toBeVisible();
  await expect(page.getByTestId('results')).toBeVisible();
  await expect(page.getByTestId('in-keywords')).toHaveValue(/Bedrock/);

  // broken and wrong schema
  await page.getByTestId('import-file').setInputFiles(write('broken.json', '{"schema":'));
  await expect(page.getByTestId('import-error')).toBeVisible();
  await page.getByTestId('import-file').setInputFiles(write('wrong.json', JSON.stringify({ ...st, schema: 'x' })));
  await expect(page.getByTestId('import-error')).toBeVisible();

  // hostile JSON: markup in strings is shown as text, tampered enums, oversize and __proto__ are rejected
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
  const evil = { ...st, form: { ...st.form, keywords: '<script>alert(1)</script>"><img src=x onerror=alert(2)>' } };
  await page.getByTestId('import-file').setInputFiles(write('evil.json', JSON.stringify(evil)));
  await expect(page.getByTestId('import-success')).toBeVisible();
  await page.waitForTimeout(300);
  expect(dialogs).toEqual([]);
  expect(await page.locator('.workspace img, .workspace script, #chat-panel img, #chat-panel script').count()).toBe(0);
  const bad: [string, string, RegExp][] = [
    ['tampered.json', JSON.stringify({ ...st, input: { ...st.input, experience: 'root' } }), /入力条件/],
    ['proto.json', '{"__proto__":{"x":1},' + JSON.stringify(st).slice(1), /./],
    ['big.json', JSON.stringify({ ...st, pad: 'x'.repeat(600_000) }), /大きすぎ/],
  ];
  for (const [name, text, re] of bad) {
    await page.getByTestId('import-file').setInputFiles(write(name, text));
    if (name === 'proto.json') await page.waitForTimeout(300);
    else await expect(page.getByTestId('import-error'), name).toContainText(re);
  }
  expect(await page.evaluate(() => ({} as Record<string, unknown>).x)).toBeUndefined();

  // drag and drop a .json file
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'dropped.json', { type: 'application/json' }));
    return d;
  }, JSON.stringify(st));
  await page.getByTestId('drop').dispatchEvent('drop', { dataTransfer: dt });
  await expect(page.getByTestId('import-success')).toBeVisible();
  await expect(page.getByTestId('json-note')).toBeVisible();
});
