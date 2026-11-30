// Phrase translation English -> spoken Japanese with a streaming LLM, falling back to a plain
// translator. All network access is injected (see adapters.ts), so this runs anywhere.
import { glossaryPrompt, normalizeEnglish, restoreNames } from './glossary';

export interface ContextPair {
  en: string;
  ja: string;
}

export const SYSTEM_PROMPT = `あなたは英語から日本語への同時通訳者です。話者の英語の断片を、聞いてすぐ分かる自然な話し言葉の日本語に訳します。
- 通訳の訳文だけを出力する。説明、引用符、括弧、前置きは付けない。
- 簡潔に。冗長な言い回しは削り、意味を保ったまま短くする。「です・ます」調。
- 文の途中の断片は、前後の文脈と自然につながる形で訳す。文末まで待たず、読点「、」で区切ってよい。
- 数字・固有名詞は正確に。${glossaryPrompt()}
- 直前の訳と重複しない。`;

export function buildUserMessage(text: string, context: ContextPair[]): string {
  const ctx = context
    .slice(-2)
    .map((c) => `英語: ${c.en}\n訳: ${c.ja}`)
    .join('\n');
  return `${ctx ? `[直前の文脈]\n${ctx}\n\n` : ''}[訳す断片]\n${normalizeEnglish(text)}`;
}

/** Cuts a stream of Japanese text into pieces at 。！？ and (once long enough) at 、. */
export class JaPieceSplitter {
  private buf = '';
  constructor(private minCommaChars = 6) {}

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      let cut = -1;
      for (let i = 0; i < this.buf.length; i++) {
        const c = this.buf[i];
        if (c === '。' || c === '！' || c === '？' || c === '\n') { cut = i; break; }
        if (c === '、' && i + 1 >= this.minCommaChars) { cut = i; break; }
      }
      if (cut < 0) break;
      const piece = this.buf.slice(0, cut + 1).trim();
      this.buf = this.buf.slice(cut + 1);
      if (piece) out.push(piece);
    }
    return out;
  }

  end(): string[] {
    const rest = this.buf.trim();
    this.buf = '';
    return rest ? [rest] : [];
  }
}

export interface TranslatorDeps {
  /** Streams text deltas from the LLM. Must reject/stop when `signal` aborts. */
  stream(system: string, user: string, signal: AbortSignal): AsyncIterable<string>;
  /** Plain translation used when the LLM fails or is slow. */
  fallback(text: string): Promise<string>;
  /** Skip the LLM and translate with the plain translator only (fast mode). */
  skipLlm?: boolean;
  /** Max wait for the first token before falling back. */
  firstTokenMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export interface TranslateResult {
  ja: string;
  usedFallback: boolean;
  /** ms from call start to the first piece. */
  firstPieceMs: number;
}

/**
 * Translates one phrase, calling onPiece for each speakable Japanese piece as it arrives.
 * If the LLM errors or has no first token within firstTokenMs, the fallback translates the
 * whole phrase. Pieces already emitted are never taken back (speech is not re-spoken).
 */
export async function translatePhrase(
  deps: TranslatorDeps,
  text: string,
  context: ContextPair[],
  onPiece: (piece: string) => void,
  outer?: AbortSignal,
): Promise<TranslateResult> {
  const t0 = Date.now();
  const setT = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clrT = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const ac = new AbortController();
  const onOuter = () => ac.abort();
  outer?.addEventListener('abort', onOuter);
  let first = false;
  let emitted = '';
  const emit = (p: string) => {
    const fixed = restoreNames(p);
    if (!first) first = true;
    emitted += fixed;
    onPiece(fixed);
  };
  const timer = setT(() => { if (!first) ac.abort(); }, deps.firstTokenMs ?? 1500);
  let firstPieceAt = 0;
  try {
    if (deps.skipLlm) throw new Error('llm skipped');
    const splitter = new JaPieceSplitter();
    const it = deps.stream(SYSTEM_PROMPT, buildUserMessage(text, context), ac.signal)[Symbol.asyncIterator]();
    const aborted = new Promise<never>((_, reject) => {
      ac.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    aborted.catch(() => undefined);
    for (;;) {
      // Race against abort so a stream that ignores the signal cannot hold up the fallback.
      const r = await Promise.race([it.next(), aborted]);
      if (r.done) break;
      if (!firstPieceAt) first = true; // first token seen: stop the timeout from firing
      for (const p of splitter.push(r.value)) {
        if (!firstPieceAt) firstPieceAt = Date.now();
        emit(p);
      }
    }
    for (const p of splitter.end()) {
      if (!firstPieceAt) firstPieceAt = Date.now();
      emit(p);
    }
    if (!emitted) throw new Error('empty translation');
    return { ja: emitted, usedFallback: false, firstPieceMs: firstPieceAt - t0 };
  } catch (err) {
    if (outer?.aborted) throw err;
    // Fall back only if nothing was spoken yet; otherwise keep what the listener already heard.
    if (emitted) return { ja: emitted, usedFallback: false, firstPieceMs: firstPieceAt - t0 };
    const ja = restoreNames(await deps.fallback(normalizeEnglish(text)));
    const splitter = new JaPieceSplitter();
    const pieces = [...splitter.push(ja), ...splitter.end()];
    for (const p of pieces) emit(p);
    return { ja: emitted, usedFallback: true, firstPieceMs: Date.now() - t0 };
  } finally {
    clrT(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}
