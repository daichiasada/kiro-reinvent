// Pure helpers for the conversation title (no AWS imports, so scripts/convtitle-check.mjs can bundle them).
export const TITLE_MAX = 30;
/** At most this many characters of conversation text go into the title prompt. */
export const TITLE_INPUT_MAX = 2000;

const QUOTES = /^[\s"'`“”‘’「」『』]+|[\s"'`“”‘’「」『』]+$/g;
const TRAILING = /[\s。.!?!?、,…・]+$/u;

/** Cleans a model reply into a title: first line, no label, no quotes, no trailing punctuation, at most TITLE_MAX characters. '' if nothing is left. */
export function normalizeTitle(raw: string): string {
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  let t = line.replace(/^(タイトル|題名|title)\s*[::]\s*/i, '').replace(QUOTES, '');
  t = Array.from(t).slice(0, TITLE_MAX).join('').replace(QUOTES, '').replace(TRAILING, '');
  return t.trim();
}

/** The conversation text sent for summarizing: the original sentences only, in order, capped. Same text the app already sends for translation. */
export function titleInput(items: { lang: string; original: string }[]): string {
  const lines = items.map((i) => `${i.lang === 'ja-JP' ? 'A' : 'B'}: ${i.original.trim()}`).filter((l) => l.length > 3);
  let out = '';
  for (const l of lines) {
    if (out.length + l.length + 1 > TITLE_INPUT_MAX) break;
    out += `${out ? '\n' : ''}${l}`;
  }
  return out;
}
