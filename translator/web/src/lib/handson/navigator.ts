import { ask, safeSourceUrl, type Origin } from '../rag';
import { keyLines } from './slides';

/**
 * Navigator: asks the existing ask() pipeline "what next?" / "why this error?" about a captured lab screen.
 * Pure helpers (maskSecrets, buildQuestion) plus one call to ask(). Design: task-issue16-phase3/navigator-design.md.
 */

export type NavigatorKind = 'next' | 'error';
export type MaskKind = 'accessKey' | 'secretKey' | 'arnAccount' | 'accountId' | 'email' | 'token';
export type MaskHits = Record<MaskKind, number>;

/** The ask Lambda rejects a question longer than this (pipeline.ts LIMITS). */
export const QUESTION_MAX = 500;
const SCREEN_MAX = 380;
// AWS error lines are long ("An error occurred (AccessDenied) when calling the CreateBucket operation: ..."); cutting at 60
// dropped the operation name and the real ask found nothing (QA US302).
const LINE_MAX = 160;
const SCREEN_LINES = 6;

// No "ハンズオン" here: the ask rewrite turned it into "AWS hands-on ..." search phrases that found nothing (QA US302).
export const PROMPTS: Record<NavigatorKind, string> = {
  next: 'AWS の画面です。この画面で次にやる操作は? 関係する AWS のサービス名も。',
  error: 'AWS の画面に出たエラーの原因と対処は? 関係する AWS のサービス名も。',
};

const emptyHits = (): MaskHits => ({ accessKey: 0, secretKey: 0, arnAccount: 0, accountId: 0, email: 0, token: 0 });

/** Counts the character classes (upper, lower, digit, symbol) present; a real secret key mixes at least three. */
const classes = (s: string) => [/[A-Z]/, /[a-z]/, /[0-9]/, /[/+=]/].filter((r) => r.test(s)).length;

/** Replaces secrets and personal identifiers with labels and counts what was replaced. Order matters: long tokens, ARNs, then the rest. */
export function maskSecrets(text: string): { text: string; hits: MaskHits } {
  const hits = emptyHits();
  const sub = (s: string, re: RegExp, kind: MaskKind, label: string, keep?: (m: string) => boolean) =>
    s.replace(re, (...args) => {
      const m = args[0] as string;
      if (keep && !keep(m)) return m;
      hits[kind]++;
      return label;
    });
  let t = text;
  t = sub(t, /[A-Za-z0-9/+=]{100,}/g, 'token', '[トークン]');
  t = t.replace(/(arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:)\d{12}(:)/g, (_m, a: string, b: string) => {
    hits.arnAccount++;
    return `${a}[アカウントID]${b}`;
  });
  t = sub(t, /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, 'email', '[メール]');
  t = sub(t, /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g, 'accessKey', '[アクセスキー]');
  t = sub(t, /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g, 'secretKey', '[秘密キー]', (m) => classes(m) >= 3);
  t = sub(t, /(?<!\d)\d{4}-?\d{4}-?\d{4}(?!\d)/g, 'accountId', '[アカウントID]');
  return { text: t, hits };
}

export const totalHits = (h: MaskHits) => Object.values(h).reduce((a, b) => a + b, 0);

/** Cuts to `max` UTF-16 units (what the server counts) without splitting a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end);
}

/**
 * Builds the single `question` string: fixed Japanese prompt, optional user wording, then the key screen lines.
 * Masking runs before cutting so a secret is never cut in half; the result never exceeds QUESTION_MAX.
 */
export function buildQuestion(kind: NavigatorKind, ocrText: string, userQuestion?: string): { question: string; hits: MaskHits } {
  const ocr = maskSecrets(ocrText);
  const user = maskSecrets((userQuestion ?? '').replace(/\s+/g, ' ').trim());
  const hits = emptyHits();
  for (const k of Object.keys(hits) as MaskKind[]) hits[k] = ocr.hits[k] + user.hits[k];
  const head = cut(user.text ? `${PROMPTS[kind]} ${user.text}` : PROMPTS[kind], 120);
  let screen = '';
  for (const line of keyLines(ocr.text, SCREEN_LINES)) {
    const next = `${screen}${screen ? '\n' : ''}${cut(line, LINE_MAX)}`;
    if (next.length > SCREEN_MAX) break;
    screen = next;
  }
  let q = screen ? `${head}\n[画面]\n${screen}` : head;
  q = cut(q, QUESTION_MAX);
  return { question: q, hits };
}

export interface NavigatorAnswer {
  answer: string;
  sources: Array<{ n: number; url: string; title: string; origin?: Origin }>;
  grounded: boolean;
}

/** Sends the (already confirmed) question to ask() with no history; masks again right before sending. */
export async function askNavigator(question: string, signal?: AbortSignal): Promise<NavigatorAnswer> {
  const q = cut(maskSecrets(question).text, QUESTION_MAX);
  let result: NavigatorAnswer = { answer: '', sources: [], grounded: false };
  await ask(q, [], (e) => {
    if (e.type === 'final') {
      result = {
        answer: e.answer,
        sources: e.sources.filter((s) => safeSourceUrl(s.url, s.origin)),
        grounded: e.grounded,
      };
    }
  }, signal);
  return result;
}
