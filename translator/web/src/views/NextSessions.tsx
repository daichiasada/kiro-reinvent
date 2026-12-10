import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type AppEvent, type Plan, deletePlan, endMs, listPlans, listUserEvents, loadBundled, nextPlan, openTab, savePlan } from '../lib/events';
import { laDate } from '../lib/eventsParse';
import { listOverrides } from '../lib/timeline/locLog';
import {
  type NextCand, type NextPick, MIN_CHARS, NEXT_DISCLOSURE, buildPool, captionExcerpt, dayLabel, findKeynote, formatOf, nextDays, nextKey, ruleNext, whenText,
} from '../lib/nextSessions';
import { compatible, fixedEvents, venueShort } from '../lib/reco';
import { recoMeta } from '../lib/recoMeta';
import { modelLabel } from '../lib/recoPlan';
import type { CaptionLine, OpRecord } from '../lib/oplog/types';
import { AppIcon, iconEl } from '../ui/icons';

/**
 * Issue #28: 「次のセッションを探す」. Reads a saved captions run (a keynote, usually), makes one Bedrock call and shows the
 * sessions to go to next, each with the caption line that motivated it. The only write is the plan, and only on 参加予定に追加.
 */
interface Result {
  topics: string[];
  picks: NextPick[];
  ai: boolean;
  error?: string;
  model?: string;
  cands: number;
  planned: NextCand[];
}

/** Answers kept for this page load only, so going back and forth does not call Bedrock again. */
const cache = new Map<string, Result>();

/** Japanese message for a failed call. The error text itself is not shown (it can be long and in English). */
export function failText(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'オフラインのため AI を使えませんでした。';
  if (/Throttl|TooManyRequests|ServiceQuota|429/i.test(`${name} ${msg}`)) return 'AI が混み合っています。少し待ってから、もう一度お試しください。';
  if (/Timeout|Abort/i.test(name)) return '時間内に AI の応答がありませんでした。';
  return 'AI を使えませんでした。';
}

export function NextSessions({ rec, lines, onBack }: { rec: OpRecord; lines: CaptionLine[]; onBack: () => void }) {
  const [events, setEvents] = useState<AppEvent[] | null>(null);
  const [plans, setPlans] = useState<Map<string, Plan>>(new Map());
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveErr, setSaveErr] = useState(false);
  const [retry, setRetry] = useState(0);
  /** When nothing is upcoming (late at night, or after the conference): search from the end of the run, ended sessions included (to watch the recordings). */
  const [past, setPast] = useState(false);
  /** Issue #38: the session the owner linked this run to (Override.linkEvent); undefined = automatic. */
  const [link, setLink] = useState<string | null | undefined>(undefined);
  const runEnd = Math.max(rec.end ?? rec.updatedAt, rec.at);
  const ex = useMemo(() => captionExcerpt(lines), [lines]);
  // Sessions from when the captions stopped, or from now when that is later (the run is being read afterwards).
  const now = useMemo(() => Date.now(), []);
  const from = past ? runEnd : Math.max(now, runEnd);
  const keynote = useMemo(() => (events ? findKeynote(events, rec.at, runEnd, link) : undefined), [events, rec.at, runEnd, link]);
  const days = useMemo(() => nextDays(from), [from]);
  const plansRef = useRef(plans);
  plansRef.current = plans;

  useEffect(() => {
    let alive = true;
    void Promise.all([loadBundled(), listUserEvents(), listPlans(), listOverrides().catch(() => [])]).then(([b, u, p, ovs]) => {
      if (!alive) return;
      setLink(ovs.find((o) => o.id === `op:${rec.id}`)?.linkEvent);
      setEvents([...b.events, ...u]);
      setPlans(new Map(p.map((x) => [x.eventId, x])));
    }).catch(() => alive && setLoadFailed(true));
    return () => { alive = false; };
  }, []);

  const tooShort = ex.chars < MIN_CHARS;
  useEffect(() => {
    if (!events || tooShort) return;
    const key = `${rec.id}:${nextKey(ex, from)}`;
    const hit = retry === 0 ? cache.get(key) : undefined;
    if (hit) return setResult(hit);
    // The pool uses the plans read at this moment; what is shown below is re-checked against the current plans.
    const pool = buildPool({ events, plans: plansRef.current, from, text: ex.text });
    if (!pool.cands.length) return setResult({ topics: [], picks: [], ai: false, cands: 0, planned: pool.planned });
    let alive = true;
    const ac = new AbortController();
    setBusy(true);
    void (async () => {
      const base = { day: laDate(from), captionsAt: rec.at, keynote: keynote?.title, cands: pool.cands.length };
      let r: Result;
      let ai: typeof import('../lib/nextSessionsAi') | undefined;
      try {
        ai = await import('../lib/nextSessionsAi');
        const out = await ai.askNext(ex, pool, keynote?.title, ac.signal);
        r = { topics: out.valid.topics, picks: out.valid.picks, ai: true, model: out.model, cands: pool.cands.length, planned: pool.planned };
        ai.logNext({ ...base, topics: r.topics, titles: r.picks.map((p) => p.cand.event.title), shown: r.picks.length, ai: true, model: out.model, latencyMs: out.latencyMs });
      } catch (err) {
        if (ac.signal.aborted) return;
        const picks = ruleNext(pool.cands);
        r = { topics: [], picks, ai: false, error: failText(err), cands: pool.cands.length, planned: pool.planned };
        ai?.logNext({ ...base, topics: [], titles: picks.map((p) => p.cand.event.title), shown: picks.length, ai: false, error: err instanceof Error ? err.name : 'error' });
      }
      if (r.ai) cache.set(key, r);
      if (!alive) return;
      setResult(r);
      setBusy(false);
    })();
    return () => { alive = false; ac.abort(); };
  }, [events, retry, past]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useCallback(async (e: AppEvent) => {
    const next = nextPlan(plansRef.current.get(e.id), e.id, 'planned');
    setPlans((m) => {
      const c = new Map(m);
      if (next) c.set(e.id, next);
      else c.delete(e.id);
      return c;
    });
    try {
      setSaveErr(false);
      if (next) await savePlan(next);
      else await deletePlan(e.id);
    } catch {
      setSaveErr(true);
      // Show what is really stored.
      void listPlans().then((p) => setPlans(new Map(p.map((x) => [x.eventId, x])))).catch(() => undefined);
    }
  }, []);

  const fixed = useMemo(() => (events ? fixedEvents(events, plans) : []), [events, plans]);
  const clashOf = (e: AppEvent) => {
    if (plans.get(e.id)) return undefined;
    return fixed.find((f) => !compatible(e, [f]));
  };
  const plannedCount = result ? result.picks.filter((p) => plans.get(p.cand.event.id)?.status === 'planned').length : 0;

  return (
    <Stack gap={3} data-testid="next-view">
      <Stack direction="horizontal" align="center" gap={2}>
        <IconButton label="字幕に戻る" icon={iconEl('back')} onClick={onBack} data-testid="next-back" />
        <Heading level={3}>次に行くセッション</Heading>
      </Stack>
      <Text size="sm" color="secondary" textWrap="pretty" data-testid="next-keynote">
        {keynote ? `この字幕は「${keynote.titleJa ?? keynote.title}」(${whenText(keynote)}) と同じ時間です。` : '基調講演の時間とは重なっていませんが、この字幕の内容から探します。'}
        {days.length > 0 && (past ? ` 字幕のあと ${dayLabel(days[0])} から ${days.length} 日間のセッション (終了したものを含む) から選びます。` : ` ${dayLabel(days[0])} から ${days.length} 日間の、まだ始まっていないセッションから選びます。`)}
      </Text>
      <Text size="xsm" color="secondary" textWrap="pretty" data-testid="next-disclosure">{NEXT_DISCLOSURE}</Text>
      {loadFailed && <Banner status="error" title="セッションの一覧を読み込めませんでした" description="ページを再読み込みしてから、もう一度お試しください。" collapsible={false} />}
      {tooShort && (
        <Text color="secondary" textWrap="pretty" data-testid="next-short">字幕の英語が短いため、おすすめを作れません (英語の字幕が {MIN_CHARS} 文字以上必要です)。</Text>
      )}
      {!tooShort && !loadFailed && (busy || !result) && (
        <Text color="secondary"><span className="with-icon"><Spinner size="sm" />字幕から次のセッションを探しています…</span></Text>
      )}
      {result && !busy && (
        <>
          {result.cands === 0 && (
            <Stack gap={2} data-testid="next-none">
              <Text color="secondary" textWrap="pretty">{past ? 'この字幕のあとのセッションに、合うものが見つかりませんでした。' : 'これから始まるセッションが見つかりませんでした (期間が終わったか、すべて予定済みか見送りです)。'}</Text>
              {!past && runEnd < now && <Button label="終わったセッションも含めて探す (録画で見る候補)" icon={iconEl('history', 16)} onClick={() => { setResult(null); setPast(true); }} data-testid="next-past" />}
            </Stack>
          )}
          {result.cands > 0 && result.picks.length === 0 && <Text color="secondary" textWrap="pretty" data-testid="next-none">字幕に合うセッションが見つかりませんでした。</Text>}
          {result.error && (
            <Stack gap={2} data-testid="next-failed">
              <Banner status="warning" title={result.error} description="字幕の単語と題名が合う候補を、端末内で選んで表示しています。字幕と予定は変わっていません。" collapsible={false} />
              <Button label="もう一度 AI で探す" icon={iconEl('refresh', 16)} onClick={() => setRetry((n) => n + 1)} data-testid="next-retry" />
            </Stack>
          )}
          {result.topics.length > 0 && (
            <Card padding={3} variant="muted">
              <Stack gap={1} data-testid="next-topics">
                <Text size="sm" color="secondary">字幕の主な話題</Text>
                <Text textWrap="pretty">{result.topics.join(' / ')}</Text>
              </Stack>
            </Card>
          )}
          {result.picks.filter((p) => plans.get(p.cand.event.id)?.status !== 'skipped').map((p, i) => (
            <PickCard key={p.cand.event.id} pick={p} rank={i + 1} plan={plans.get(p.cand.event.id)} ended={endMs(p.cand.event) < now} clash={endMs(p.cand.event) < now ? undefined : clashOf(p.cand.event)} onToggle={() => void toggle(p.cand.event)} />
          ))}
          {saveErr && <Banner status="error" title="予定を保存できませんでした" description="もう一度タップしてください。" collapsible={false} />}
          {result.planned.length > 0 && (
            <Stack gap={1} data-testid="next-planned">
              <Text size="sm" color="secondary">この字幕に関係する、もう予定に入っているセッション</Text>
              {result.planned.map((c) => (
                <Text key={c.event.id} size="sm" textWrap="pretty" data-testid="next-planned-item">
                  <span className="with-icon"><AppIcon name="check" size={16} color="accent" />{`${whenText(c.event)} ${c.event.title} (${plans.get(c.event.id)?.status === 'attended' ? '参加済み' : '参加予定'})`}</span>
                </Text>
              ))}
            </Stack>
          )}
          {plannedCount > 0 && <Button label={`イベントで予定を見る (${plannedCount} 件追加)`} icon={iconEl('ticket', 16)} variant="secondary" onClick={() => openTab('events')} data-testid="next-open-events" />}
          <Text size="xsm" color="secondary" textWrap="pretty">
            {result.ai ? `Bedrock (${modelLabel(result.model ?? '')}) が候補 ${result.cands} 件から選びました。時間と会場は端末で確かめています。` : `候補 ${result.cands} 件から端末内で選びました。`}
          </Text>
        </>
      )}
    </Stack>
  );
}

function PickCard({ pick, rank, plan, ended, clash, onToggle }: { pick: NextPick; rank: number; plan?: Plan; ended: boolean; clash?: AppEvent; onToggle: () => void }) {
  const e = pick.cand.event;
  const m = recoMeta(e.code);
  const planned = plan?.status === 'planned' || plan?.status === 'attended';
  return (
    <Card padding={3} variant={rank === 1 ? 'default' : 'muted'}>
      <Stack gap={2} data-testid="next-card" data-event-id={e.id} data-code={e.code ?? ''} data-source={pick.source} data-planned={planned ? 'yes' : 'no'}>
        <Stack direction="horizontal" align="center" gap={1.5} wrap="wrap">
          <Text hasTabularNumbers><strong>{whenText(e)}</strong></Text>
          {formatOf(pick.cand) && <Badge label={formatOf(pick.cand)} />}
          {m.level > 0 && <Badge variant="neutral" label={`L${m.level}`} />}
          {pick.source === 'ai' ? <Badge variant="purple" label="AI" icon={<AppIcon name="sparkles" size={16} />} /> : <Badge variant="neutral" label="ルール" />}
        </Stack>
        <Heading level={4}>{e.title}</Heading>
        {e.titleJa && e.titleJa !== e.title && <Text size="sm" color="secondary" textWrap="pretty">{e.titleJa}</Text>}
        <Text size="sm" color="secondary" textWrap="pretty">
          <span className="with-icon"><AppIcon name="pin" size={16} />{`${venueShort(e.venueId)}${e.code ? ` ・ ${e.code}` : ''} ・ ${pick.cand.track}`}</span>
        </Text>
        <Text size="sm" textWrap="pretty" data-testid="next-reason">
          <span className="with-icon"><AppIcon name={pick.source === 'ai' ? 'sparkles' : 'check'} size={16} color="accent" />{pick.reason}</span>
        </Text>
        {pick.evidence && <Text size="sm" color="secondary" textWrap="pretty" data-testid="next-evidence">{`字幕: “${pick.evidence}”`}</Text>}
        {clash && <Text size="sm" color="secondary" textWrap="pretty" data-testid="next-clash"><span className="with-icon"><AppIcon name="warning" size={16} color="warning" />{`「${clash.title.slice(0, 40)}」と時間が重なるか、移動が間に合いません`}</span></Text>}
        {ended && plan?.status !== 'attended' ? (
          <Badge variant="neutral" label="終了したセッション" />
        ) : plan?.status === 'attended' ? (
          <Badge variant="success" label="参加済み" icon={<AppIcon name="check" size={16} />} />
        ) : planned ? (
          <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
            <Badge variant="info" label="参加予定" icon={<AppIcon name="check" size={16} />} />
            <Button label="予定から外す" icon={iconEl('undo', 16)} variant="ghost" onClick={onToggle} aria-label={`${e.title} を参加予定から外す`} data-testid="next-undo" />
          </Stack>
        ) : (
          <Button label="参加予定に追加" icon={iconEl('plus', 16)} variant="primary" onClick={onToggle} aria-label={`${e.title} を参加予定に追加`} data-testid="next-add" />
        )}
      </Stack>
    </Card>
  );
}
