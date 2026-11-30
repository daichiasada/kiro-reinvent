import type { Page } from '@playwright/test';

/** The condition form is a collapsible panel under the chat. Opens it when closed (no-op when already open). */
export async function openForm(page: Page) {
  const t = page.getByTestId('form-toggle');
  await t.waitFor();
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click();
  await page.getByTestId('submit').waitFor();
}

export interface ChatCall {
  body: any;
  headers: Record<string, string>;
}
/** Fix the /api/chat answers (no Bedrock). `answer` gets the parsed request and the call number (1 based). */
export async function mockChat(page: Page, answer: (body: any, n: number) => { status?: number; body: unknown; delay?: number }) {
  const calls: ChatCall[] = [];
  await page.route('**/api/chat', async (r) => {
    const body = JSON.parse(r.request().postData() ?? '{}');
    calls.push({ body, headers: r.request().headers() });
    const a = answer(body, calls.length);
    if (a.delay) await new Promise((x) => setTimeout(x, a.delay));
    await r.fulfill({ status: a.status ?? 200, contentType: 'application/json', body: JSON.stringify(a.body) });
  });
  return calls;
}

/** A well formed chat reply. */
export const chatReply = (o: Record<string, unknown> = {}) => ({
  ok: true, reply: 'ハンズオンと講義のどちらが好みですか。', input: {
    experience: 'saa', goal: 'handson', tracks: [], keywords: '', formats: [], days: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'], timeFrom: '08:00', timeTo: '20:00', venues: [], avoid: '', englishAnxiety: false, perDay: 5,
  }, ready: false, quickReplies: ['ハンズオン', '講義'], summary: '', mode: 'ai', changed: [], ...o,
});
