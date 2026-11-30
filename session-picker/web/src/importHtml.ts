import { MAX_STATE_BYTES, parseState, type ParseResult } from './core';
import { STATE_ELEMENT_ID } from './exportHtml';

/**
 * Read the state from an exported HTML file. The HTML is parsed into an inert document (DOMParser never runs scripts or
 * loads resources) and only the text of script#picker-state is read. Nothing from the file's body is ever inserted into
 * the page. The state is then validated by parseState.
 */
const HTML_MAX_BYTES = MAX_STATE_BYTES * 3;

export function stateFromHtml(html: string): ParseResult {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const el = doc.querySelectorAll(`script#${STATE_ELEMENT_ID}[type="application/json"]`);
  if (el.length !== 1) return { ok: false, error: '状態データが見つかりません。このアプリで書き出した HTML を選んでください。' };
  return parseState(el[0].textContent ?? '');
}

export async function readStateFile(file: File): Promise<ParseResult> {
  // Size first, from File.size, before reading anything.
  const isJson = /\.json$/i.test(file.name) || file.type === 'application/json';
  if (file.size > (isJson ? MAX_STATE_BYTES : HTML_MAX_BYTES)) return { ok: false, error: 'ファイルが大きすぎます (最大 1.5 MB、JSON は 512 KB)。' };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: 'ファイルを読み取れませんでした。' };
  }
  // JSON file (leading '{') goes straight to parseState; anything else is treated as an exported HTML.
  if (text.trimStart().startsWith('{')) return parseState(text);
  return stateFromHtml(text);
}
