import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState } from 'react';
import { LONG_NOTE, SUMMARY_DISCLOSURE, readSummary, summaryText } from '../lib/captionSummary';
import { MIN_CHARS, captionExcerpt } from '../lib/nextSessions';
import { getCaptionText, saveCaptionSummary } from '../lib/oplog/log';
import type { CaptionLine, CaptionSummary as Summary } from '../lib/oplog/types';
import { modelLabel } from '../lib/recoPlan';
import { iconEl } from '../ui/icons';
import { failText } from './NextSessions';

/** Plain-text view of a saved summary (no HTML anywhere: every string is a React text node). */
export function SummaryBody({ s }: { s: Summary }) {
  return (
    <Stack gap={2} data-testid="sum-body">
      <Text textWrap="pretty" data-testid="sum-overview">{s.overview}</Text>
      {s.points.length > 0 && (
        <Stack gap={1} data-testid="sum-points">
          <Heading level={4}>要点</Heading>
          {s.points.map((p) => <Text key={p} size="sm" textWrap="pretty" data-testid="sum-point">{`・${p}`}</Text>)}
        </Stack>
      )}
      {s.notes.length > 0 && (
        <Stack gap={1} data-testid="sum-notes">
          <Heading level={4}>発表された製品・機能</Heading>
          {s.notes.map((p) => <Text key={p} size="sm" textWrap="pretty" data-testid="sum-note">{`・${p}`}</Text>)}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * Issue #30: 要約. Nothing runs by itself: 要約する (or もう一度) makes one Bedrock call. The previous summary stays on screen and in
 * storage until a new one has succeeded. `getLines` is read at the tap, so a live run is summarized up to that moment.
 */
export function SummaryPanel({ runId, runAt, getLines }: { runId: string; runAt: number; getLines: () => CaptionLine[] }) {
  const [summary, setSummary] = useState<Summary | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [short, setShort] = useState(false);
  const [kept, setKept] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const ac = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void (runId ? getCaptionText(runId).catch(() => undefined) : Promise.resolve(undefined)).then((t) => {
      if (!alive) return;
      setSummary((cur) => cur ?? readSummary(t?.summary));
      setLoaded(true);
    });
    return () => { alive = false; };
  }, [runId]);
  useEffect(() => () => ac.current?.abort(), []);

  const start = async () => {
    if (busy) return;
    const ex = captionExcerpt(getLines());
    setError('');
    setShort(false);
    if (ex.chars < MIN_CHARS) return setShort(true);
    const c = new AbortController();
    ac.current = c;
    setBusy(true);
    try {
      const ai = await import('../lib/captionSummaryAi');
      const s = await ai.askSummary(ex, c.signal);
      if (c.signal.aborted) return;
      setSummary(s);
      setKept(null);
      setKept(await saveCaptionSummary(runId, runAt, s));
    } catch (err) {
      if (!c.signal.aborted) setError(failText(err));
    } finally {
      if (ac.current === c) { ac.current = null; setBusy(false); }
    }
  };
  const cancel = () => { ac.current?.abort(); ac.current = null; setBusy(false); };
  const copy = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summaryText(summary));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };

  return (
    <Stack gap={3} data-testid="sum-panel">
      {summary && (
        <Card padding={3} variant="muted">
          <Stack gap={2}>
            <SummaryBody s={summary} />
            <Text size="xsm" color="secondary" textWrap="pretty" data-testid="sum-meta">
              {`${modelLabel(summary.model)} が字幕の英語から作りました。聞き取りの誤りや言い落としがあるかもしれません。${summary.sampled ? ' 一部の行から作っています。' : ''}`}
            </Text>
            {kept === false && <Text size="xsm" color="secondary" data-testid="sum-notkept">この要約は端末に保存されません (字幕の本文を保存する設定がオフか、記録がありません)。</Text>}
          </Stack>
        </Card>
      )}
      {busy ? (
        <Stack direction="horizontal" align="center" gap={2} wrap="wrap" data-testid="sum-busy">
          <Spinner size="sm" label="要約しています" />
          <Text color="secondary">要約しています…</Text>
          <Button label="キャンセル" variant="secondary" onClick={cancel} data-testid="sum-cancel" />
        </Stack>
      ) : (
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button
            label={summary ? 'もう一度' : '要約する'}
            icon={iconEl(summary ? 'refresh' : 'sparkles')}
            variant={summary ? 'secondary' : 'primary'}
            isDisabled={!loaded}
            onClick={() => void start()}
            data-testid={summary ? 'sum-again' : 'sum-start'}
          />
          {summary && <Button label={copied ? 'コピー済' : '要約をコピー'} icon={iconEl(copied ? 'check' : 'copy')} onClick={() => void copy()} data-testid="sum-copy" />}
        </Stack>
      )}
      {short && <Text color="secondary" textWrap="pretty" data-testid="sum-short">字幕の英語が短いため、要約できません (英語の字幕が {MIN_CHARS} 文字以上必要です)。</Text>}
      {error && <Banner status="warning" title={error} description={summary ? '前の要約はそのまま残しています。字幕も変わっていません。' : '字幕は変わっていません。'} collapsible={false} data-testid="sum-error" />}
      <Text size="xsm" color="secondary" textWrap="pretty" data-testid="sum-disclosure">{`${SUMMARY_DISCLOSURE} ${LONG_NOTE}。`}</Text>
    </Stack>
  );
}
