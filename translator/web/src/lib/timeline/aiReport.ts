import { ConverseCommand, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../../config';
import { bedrock } from '../aws';
import { REPORT_SYSTEM_PROMPT, SUMMARY_SYSTEM_PROMPT, reportUserMessage, sessionSummaryFacts, validateDraft, type Facts, type Warning } from './aiFacts';
import type { TimelineItem } from './types';

/** Claude Haiku 4.5 (US inference profile). The same model re:Voice uses; chosen in TIMELINE_DESIGN.md. */
export const DEFAULT_DRAFT_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const modelId = () => getConfig().voiceModelId ?? DEFAULT_DRAFT_MODEL;

export interface Draft {
  markdown: string;
  warnings: Warning[];
}

/** Streams a report draft built only from `facts`, then validates it against the same facts. */
export async function generateDraft(facts: Facts, title: string, onText: (full: string) => void, signal?: AbortSignal): Promise<Draft> {
  if (!facts.text.trim()) throw new Error('この期間には記録がありません');
  const res = await bedrock().send(
    new ConverseStreamCommand({
      modelId: modelId(),
      system: [{ text: REPORT_SYSTEM_PROMPT }],
      messages: [{ role: 'user', content: [{ text: reportUserMessage(facts, title) }] }],
      inferenceConfig: { maxTokens: 4000, temperature: 0.2 },
    }),
    { abortSignal: signal },
  );
  let md = '';
  for await (const ev of res.stream ?? []) {
    const t = ev.contentBlockDelta?.delta?.text;
    if (t) {
      md += t;
      onText(md);
    }
  }
  if (!md.trim()) throw new Error('下書きが空でした。もう一度お試しください');
  return { markdown: md, warnings: validateDraft(md, facts.text, facts.days) };
}

/** One or two lines about one session, from its title and the user's own notes only. */
export async function summarizeSession(it: TimelineItem, kids: TimelineItem[], signal?: AbortSignal): Promise<Draft> {
  const f = sessionSummaryFacts(it, kids);
  const res = await bedrock().send(
    new ConverseCommand({
      modelId: modelId(),
      system: [{ text: SUMMARY_SYSTEM_PROMPT }],
      messages: [{ role: 'user', content: [{ text: f.message }] }],
      inferenceConfig: { maxTokens: 300, temperature: 0.2 },
    }),
    { abortSignal: signal },
  );
  const text = res.output?.message?.content?.map((c) => c.text ?? '').join('').trim() ?? '';
  if (!text) throw new Error('要約を作れませんでした');
  return { markdown: text, warnings: validateDraft(text, f.text, []).filter((w) => w.kind !== 'date') };
}
