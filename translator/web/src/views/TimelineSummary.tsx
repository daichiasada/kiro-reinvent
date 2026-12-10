import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState } from 'react';
import { captionTextEnabled } from '../lib/oplog/settings';
import { missingCaps, missingConvs, planBatch, resultLine, runBatch, type BatchResult, type Target, MIN_CAPS_LINES } from '../lib/timeline/summaryBatch';
import { makeSummary } from '../lib/timeline/summaryRun';
import type { TimelineData } from '../lib/timeline/load';
import type { TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { failText } from './NextSessions';

const reasonOf = (err: unknown) => (err instanceof Error && err.message === 'empty' ? 'AI が題名を返さなかった' : failText(err).replace(/。$/, ''));

/** The one summary target of an item (a conversation or a finished captions run) that has no summary yet. */
export function targetOf(item: TimelineItem, data: TimelineData): Target | undefined {
  return missingConvs([item], data.convs)[0] ?? missingCaps([item], data.summaries, true)[0];
}

/** Issue #38 item 5a: 「要約を作る」 on one item. One tap = one call; nothing runs by itself; a failure changes nothing. */
export function MakeSummary({ item, data, onChanged }: { item: TimelineItem; data: TimelineData; onChanged: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const ac = useRef<AbortController | null>(null);
  useEffect(() => () => ac.current?.abort(), []);
  const t = targetOf(item, data);
  const textOff = item.kind === 'captions' && !captionTextEnabled();
  if (!t) return null;
  if (textOff) return <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-mksum-off">字幕の本文を保存しない設定のため、要約は作れません。</Text>;

  const start = async () => {
    const c = new AbortController();
    ac.current = c;
    setBusy(true);
    setError('');
    setNote('');
    try {
      const r = await makeSummary(t, c.signal);
      if (c.signal.aborted) return;
      if (r.status === 'skipped') setNote(`作りませんでした (${r.reason})。`);
      await onChanged();
    } catch (err) {
      if (!c.signal.aborted) setError(reasonOf(err));
    } finally {
      if (ac.current === c) { ac.current = null; setBusy(false); }
    }
  };
  const cancel = () => { ac.current?.abort(); ac.current = null; setBusy(false); };

  return (
    <section className="tl-section" aria-label="要約を作る" data-testid="tl-mksum">
      {busy ? (
        <div className="tl-mksum-row" data-testid="tl-mksum-busy">
          <Spinner size="sm" label="要約しています" />
          <Text color="secondary">要約しています…</Text>
          <Button label="キャンセル" variant="secondary" onClick={cancel} data-testid="tl-mksum-cancel" />
        </div>
      ) : (
        <Button label="要約を作る" icon={iconEl('sparkles')} onClick={() => void start()} data-testid="tl-mksum-start" />
      )}
      {note && <Text size="sm" color="secondary" data-testid="tl-mksum-note">{note}</Text>}
      {error && <Banner status="warning" title={`要約を作れませんでした: ${error}`} description="記録は変わっていません。もう一度お試しください。" collapsible={false} data-testid="tl-mksum-error" />}
      <Text size="xsm" color="secondary" textWrap="pretty">{item.kind === 'conv' ? '会話の原文を Bedrock に送り、20 から 30 字の題名を付けます。' : '字幕の英語本文 (最大 1 万文字) を Bedrock に送って要約します。'}ボタンを押したときだけ 1 回送ります。</Text>
    </section>
  );
}

type Phase = 'idle' | 'confirm' | 'running' | 'done';

/** Issue #38 item 5a: 「要約のないものをまとめて作る」 for the shown day. Counts, confirms (count + cost), runs one at a time, cancel any time. */
export function SummaryBatch({ items, data, scope, onChanged }: { items: TimelineItem[]; data: TimelineData; scope: string; onChanged: () => void | Promise<void> }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [prog, setProg] = useState<BatchResult | null>(null);
  const [result, setResult] = useState('');
  const ac = useRef<AbortController | null>(null);
  useEffect(() => () => ac.current?.abort(), []);
  const textOn = captionTextEnabled();
  const plan = planBatch(missingConvs(items, data.convs), missingCaps(items, data.summaries, textOn));
  const n = plan.convTotal + plan.capsTotal;
  const calls = plan.convs.length + plan.caps.length;

  const go = async () => {
    const c = new AbortController();
    ac.current = c;
    const targets = [...plan.convs, ...plan.caps];
    setPhase('running');
    setProg({ made: 0, skipped: 0, failed: 0, reasons: {}, cancelled: false, done: 0, total: targets.length });
    setResult('');
    const r = await runBatch(targets, makeSummary, { signal: c.signal, reasonOf, onProgress: setProg });
    if (ac.current === c) ac.current = null;
    setResult(resultLine(r));
    setPhase('done');
    await onChanged();
  };

  if (phase === 'idle' && n === 0 && !result) return null;
  return (
    <div className="tl-batch" data-testid="tl-batch">
      {phase === 'running' ? (
        <div className="tl-mksum-row" data-testid="tl-batch-busy">
          <Spinner size="sm" label="要約を作っています" />
          <Text color="secondary" hasTabularNumbers data-testid="tl-batch-progress">{`要約を作っています ${prog?.done ?? 0} / ${prog?.total ?? 0}`}</Text>
          <Button label="キャンセル" variant="secondary" onClick={() => ac.current?.abort()} data-testid="tl-batch-cancel" />
        </div>
      ) : (
        n > 0 && <Button label={`要約のないものをまとめて作る (${n})`} icon={iconEl('sparkles')} onClick={() => setPhase('confirm')} data-testid="tl-batch-open" />
      )}
      {result && phase !== 'running' && <Text size="sm" textWrap="pretty" data-testid="tl-batch-result">{result}</Text>}
      <AlertDialog
        isOpen={phase === 'confirm'}
        onOpenChange={(o) => !o && setPhase('idle')}
        title={`要約を ${calls} 件作りますか?`}
        description={[
          `${scope}の、要約のない会話 ${plan.convTotal} 件と字幕 ${plan.capsTotal} 件があります。`,
          `今回は新しい順に、会話 ${plan.convs.length} 件と字幕 ${plan.caps.length} 件 (1 回の上限は会話 20 件、字幕 10 件) を、1 件ずつ作ります。`,
          `Bedrock を ${calls} 回呼びます。費用は最大でも約 ${plan.yen} 円 ($${plan.usd.toFixed(3)}) の目安です (1 ドル 155 円の仮定)。`,
          `途中でキャンセルでき、できた分は残ります。すでにあるタイトルと要約は上書きしません。${textOn ? '' : '字幕の本文を保存しない設定のため、字幕は対象外です。'}`,
          `字幕は ${MIN_CAPS_LINES} 行以上のものだけ数えています。`,
        ].join(' ')}
        actionLabel="作る"
        cancelLabel="やめる"
        onAction={() => void go()}
      />
    </div>
  );
}
