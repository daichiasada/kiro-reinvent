import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type AppEvent, type Plan, type PlanStatus, endMs, startMs } from '../lib/events';
import { laTime } from '../lib/eventsParse';
import {
  type Kind, type Prefs, type Slot, DEFAULT_PREFS, KIND_LABEL, PICKABLE_TRACKS, ROLES,
  interestText, loadMemoTerms, loadPrefs, methodLabel, planDay, reasonText, savePrefs,
} from '../lib/reco';
import { type ShownAlt, AI_DISCLOSURE, buildPlanInput, modelLabel, planKey, planState, swapRaw, validatePlan } from '../lib/recoPlan';
import type { CachedPlan } from '../lib/recoAi';
import { getConfig } from '../config';
import { TRACKS } from '../lib/recoMeta';
import { VENUES, venueById } from '../lib/venues';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { DayTabs } from '../ui/DayTabs';
import { AppIcon, iconEl } from '../ui/icons';
import './place.css';

type Embed = { sims?: Map<string, number>; prefs: Prefs; source: 'cache' | 'live' | 'none' | 'failed'; error?: string };
/** 'wait' = inputs not ready (embedding pending), 'empty' = no candidates to send. */
type AiState = 'wait' | 'loading' | 'ready' | 'failed' | 'empty';
type AiView = { entry: CachedPlan; cached: boolean };

interface Props {
  events: AppEvent[];
  plans: Map<string, Plan>;
  day: string;
  days: string[];
  dayLabel: (d: string) => string;
  onDay: (d: string) => void;
  onStatus: (e: AppEvent, s: PlanStatus) => Promise<void>;
}

const KINDS = Object.keys(KIND_LABEL) as Kind[];
const LEVELS = [100, 200, 300, 400];
/** Quiet time after the inputs change before calling Bedrock, so a burst of taps makes one request. */
const AI_DEBOUNCE_MS = 400;

export function RecommendView({ events, plans, day, days, dayLabel, onDay, onStatus }: Props) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [ready, setReady] = useState(false);
  const [editing, setEditing] = useState(false);
  const [memoTerms, setMemoTerms] = useState<string[]>([]);
  const [embed, setEmbed] = useState<Embed | null>(null);
  const [aiView, setAiView] = useState<AiView | null>(null);
  const [aiState, setAiState] = useState<AiState>('wait');
  const [aiErr, setAiErr] = useState<string | null>(null);
  const [regen, setRegen] = useState(0);
  const force = useRef(false);
  const showToast = useToast();
  const [updated, setUpdated] = useState(Date.now());
  // The undo button toggles the plan, so it must see the plans of the latest render, not those at tap time.
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  useEffect(() => {
    void loadPrefs().then((p) => { setPrefs(p); setEditing(!p.onboarded); setReady(true); }).catch(() => setReady(true));
  }, []);

  // memo terms: derived on device, only when the toggle is on
  useEffect(() => {
    if (!prefs.useMemo) return setMemoTerms([]);
    void loadMemoTerms().then(setMemoTerms).catch(() => setMemoTerms([]));
  }, [prefs.useMemo]);

  // query embedding: interest text only; falls back to rules on any failure
  const text = prefs.onboarded ? interestText(prefs) : '';
  useEffect(() => {
    setEmbed(null);
    if (!text) return;
    let alive = true;
    void import('../lib/recoEmbed').then((m) => m.embedInterests(prefs)).then((r) => {
      if (!alive) return;
      setEmbed(r);
      if (r.source === 'live') setPrefs((p) => ({ ...p, queryHash: r.prefs.queryHash, queryVec: r.prefs.queryVec }));
      setUpdated(Date.now());
    }).catch((e: unknown) => alive && setEmbed({ prefs, source: 'failed', error: e instanceof Error ? e.message : String(e) }));
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = !!text && !embed;
  const inp = useMemo(() => ({ prefs, events, plans, sims: embed?.sims, memoTerms }), [prefs, events, plans, embed, memoTerms]);
  const plan = useMemo(() => (prefs.onboarded && ready ? planDay(inp, day) : null), [inp, day, ready, prefs.onboarded]);

  // ---------- Bedrock day plan ----------
  const aiOn = ready && prefs.onboarded && prefs.aiPlan && !editing;
  const model = aiOn ? getConfig().modelId : '';
  const pi = useMemo(() => (aiOn && !pending ? buildPlanInput(inp, day) : null), [aiOn, pending, inp, day]);
  const key = pi ? planKey(pi, model) : null;
  useEffect(() => {
    if (!pi || !key) return setAiState('wait');
    if (!pi.cands.length) return setAiState('empty');
    let alive = true;
    const ac = new AbortController();
    const forced = force.current;
    force.current = false;
    void (async () => {
      const ai = await import('../lib/recoAi');
      if (!forced) {
        const hit = await ai.getCachedPlan(key).catch(() => undefined);
        if (!alive) return;
        if (hit) {
          setAiView({ entry: hit, cached: true });
          setAiErr(null);
          return setAiState('ready');
        }
      }
      setAiState('loading');
      await new Promise((r) => setTimeout(r, AI_DEBOUNCE_MS));
      if (!alive) return;
      try {
        const entry = { ...(await ai.generatePlan(pi, ac.signal)), key };
        await ai.putCachedPlan(entry).catch(() => undefined);
        if (!alive) return;
        setAiView({ entry, cached: false });
        setAiErr(null);
        setAiState('ready');
      } catch (err) {
        if (!alive) return;
        setAiErr(err instanceof Error ? err.message : String(err));
        setAiState('failed');
      }
    })();
    return () => { alive = false; ac.abort(); };
  }, [key, regen]); // eslint-disable-line react-hooks/exhaustive-deps

  // The shown plan is always re-validated against the current plans, so a stale entry (inputs just changed) stays safe.
  const valid = useMemo(
    () => (pi && plan && aiView && aiView.entry.day === day ? validatePlan(aiView.entry.raw, pi, plan) : null),
    [pi, plan, aiView, day],
  );
  // The cache key ignores 参加する/見送る so the plan stays stable while the user works through it. A plan whose AI
  // picks are all used up stays cached and is not regenerated automatically: only 作り直す makes a new one.
  const vState = valid ? planState(valid) : null;
  const showAi = aiOn && aiState !== 'failed' && vState === 'ok';
  const usedUp = aiOn && aiState === 'ready' && vState === 'used-up';
  const aiFailed = aiOn && (aiState === 'failed' || (aiState === 'ready' && vState === 'invalid'));

  const save = async (p: Prefs) => {
    const next = { ...p, onboarded: true };
    setPrefs(next);
    setEditing(false);
    await savePrefs(next).catch(() => undefined);
  };

  const act = useCallback(async (e: AppEvent, s: PlanStatus) => {
    await onStatus(e, s);
    setUpdated(Date.now());
    const text = s === 'planned' ? `「${e.title.slice(0, 40)}」を参加予定にしました` : `「${e.title.slice(0, 40)}」を見送りました。次の候補に差し替えます`;
    showToast({
      body: <span data-testid="reco-toast">{text}</span>,
      endContent: <Button label="元に戻す" variant="ghost" icon={iconEl('undo', 16)} onClick={() => void statusRef.current(e, s)} data-testid="reco-undo" />,
      autoHideDuration: 8000,
      uniqueID: 'reco-undo',
    });
  }, [onStatus, showToast]);

  const swap = async (pick: ShownAlt, alt: ShownAlt) => {
    if (!aiView) return;
    const entry = { ...aiView.entry, raw: swapRaw(aiView.entry.raw, pick, alt) };
    setAiView({ ...aiView, entry });
    showToast({ body: <span data-testid="reco-toast">「{alt.sc.event.title.slice(0, 40)}」に入れ替えました</span>, autoHideDuration: 4000, uniqueID: 'reco-swap' });
    await import('../lib/recoAi').then((m) => m.putCachedPlan(entry)).catch(() => undefined);
  };
  const rebuild = () => { force.current = true; setRegen((n) => n + 1); };
  const dismissNotice = () => {
    setPrefs((p) => {
      const next = { ...p, aiNoticeSeen: true };
      void savePrefs(next).catch(() => undefined);
      return next;
    });
  };

  if (!ready) return <p className="empty-line"><span className="with-icon"><Spinner size="sm" />読み込み中…</span></p>;

  const rules = !embed?.sims;
  const narrow = pending ? '端末内ルール (意味検索を準備中…)' : methodLabel(!rules);
  const mName = modelLabel(model);
  const status = (showAi || usedUp) && aiView
    ? `Bedrock (${mName})・絞り込み ${narrow}・候補 ${aiView.entry.cands} 件・生成 ${laTime(aiView.entry.generatedAt)}${aiView.cached ? ' (キャッシュ)' : ''}`
    : aiOn && (aiState === 'loading' || aiState === 'wait')
      ? `Bedrock (${mName}) でプランを作成中…・絞り込み ${narrow}${pi ? `・候補 ${pi.cands.length} 件` : ''}`
      : `${narrow}${plan ? `・候補 ${plan.candidates} 件` : ''}・更新 ${laTime(updated)}`;
  type Row = { kind: 'fixed'; e: AppEvent } | { kind: 'slot'; pick: ShownAlt; alts: ShownAlt[]; from?: Slot['from'] };
  const slots: Row[] = showAi && valid
    ? valid.picks.map((p) => ({ kind: 'slot' as const, pick: p, alts: p.alts, from: p.from }))
    : (plan?.slots ?? []).map((s) => ({ kind: 'slot' as const, pick: { sc: s.pick, source: 'rule' as const, reason: '' }, alts: s.alt ? [{ sc: s.alt, source: 'rule' as const, reason: '' }] : [], from: s.from }));
  const at = (r: Row) => startMs(r.kind === 'fixed' ? r.e : r.pick.sc.event);
  const timeline: Row[] = plan ? [...plan.fixed.map((e) => ({ kind: 'fixed' as const, e })), ...slots].sort((a, b) => at(a) - at(b)) : [];
  const aiData = !aiOn ? 'off' : showAi ? 'ready' : usedUp ? 'used-up' : aiFailed ? 'failed' : aiState;

  return (
    <div className="reco" data-testid="reco" data-ai={aiData}>
      <p className="reco-status" role="status" data-testid="reco-status">
        <AppIcon name="idea" size={16} color="accent" />
        <span>方式: {status}</span>
      </p>
      {embed?.source === 'failed' && (
        <div data-testid="reco-offline"><Banner status="warning" title="オフライン用の簡易おすすめ" description="意味検索を使えないため、ルールだけで選んでいます。" collapsible={false} /></div>
      )}
      <div data-testid="reco-privacy">
        <Banner status="info" icon={iconEl('lock')} title="データの扱い" collapsible={{ defaultIsOpen: false }}>
          <Text as="p" size="sm" textWrap="pretty">
            好みと参加履歴は端末に保存し、メモ由来の語は端末の中だけで使います。ネットワークに送るのは、選んだトラック名と入力したキーワードから作る関心の文 (埋め込み用) と、AI プランがオンのときの次の内容だけです。{AI_DISCLOSURE}
            会場間の移動は距離に関係なく 30 分以上あけて計算します (45 分未満は「ギリギリ」表示)。AI の出力もこの決まりで端末が確かめ、守れない候補は表示しません。
          </Text>
        </Banner>
      </div>

      {editing ? (
        <PrefsForm initial={prefs} first={!prefs.onboarded} onSave={save} onLater={() => (prefs.onboarded ? setEditing(false) : void save(prefs))} memoTerms={memoTerms} />
      ) : (
        <div className="chips">
          <Button label="条件を変更" icon={iconEl('settings')} variant="ghost" onClick={() => setEditing(true)} data-testid="reco-edit" />
        </div>
      )}

      {!editing && (
        <>
          {aiOn && !prefs.aiNoticeSeen && (
            <div data-testid="reco-ai-notice">
              <Banner status="info" icon={iconEl('sparkles')} title="AI プランを使っています" description={`${AI_DISCLOSURE} 「条件を変更」でオフにできます。`} collapsible={false} isDismissable dismissLabel="確認しました" onDismiss={dismissNotice} />
            </div>
          )}
          <DayTabs days={days} day={day} dayLabel={dayLabel} onDay={onDay} />
          {aiFailed && (
            <div data-testid="reco-ai-fallback">
              <Banner status="warning" title="AI を使えませんでした。端末内のおすすめを表示します" description={aiErr ? `理由: ${aiErr}` : 'AI の答えに、表示できる候補がありませんでした。'} collapsible={false}
                endContent={<Button label="再試行" variant="ghost" icon={iconEl('refresh', 16)} onClick={rebuild} data-testid="reco-ai-retry" />} />
            </div>
          )}
          {!aiOn && prefs.onboarded && (
            <p className="empty-line" data-testid="reco-ai-off"><span className="with-icon"><AppIcon name="info" size={16} color="secondary" />AI プランはオフです。端末内のおすすめを表示しています。</span></p>
          )}
          {aiOn && !aiFailed && aiState !== 'empty' && (
            <AiPlanCard
              busy={aiState === 'loading' || aiState === 'wait'}
              summary={showAi ? valid?.summary : undefined}
              usedUp={usedUp && valid ? (valid.used > 0 ? 'decided' : 'stale') : undefined}
              counts={showAi && valid ? { ai: valid.aiCount, rule: valid.picks.length - valid.aiCount, dropped: valid.dropped.length, stale: valid.stale.length } : undefined}
              onRebuild={rebuild}
            />
          )}
          {plan && !plan.slots.length && !(showAi && valid?.picks.length) && (
            <div className="empty-note">
              <AppIcon name="search" size={24} color="secondary" />
              <Text color="secondary" textWrap="balance">この日に合う候補が見つかりません。「条件を変更」で関心やレベルの範囲を広げてみてください。</Text>
            </div>
          )}
          <div className="ev-list">
            {timeline.map((t) => t.kind === 'fixed' ? (
              <FixedRow key={t.e.id} e={t.e} onUndo={() => void onStatus(t.e, plans.get(t.e.id)?.status ?? 'planned')} status={plans.get(t.e.id)?.status} />
            ) : (
              <section key={t.pick.sc.event.id} className="reco-slot" aria-label={`${laTime(startMs(t.pick.sc.event))} の枠`}>
                <RecoCard item={t.pick} ai={showAi} rank="第1候補" from={t.from} onAct={act} />
                {t.alts.map((a) => (
                  <RecoCard key={a.sc.event.id} item={a} ai={showAi} rank="第2候補" onAct={act} onSwap={showAi ? () => void swap(t.pick, a) : undefined} />
                ))}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const USED_UP_TEXT = {
  decided: 'AI が選んだ候補は、すべて「参加する」か「見送る」を選び終えました。空いた時間には端末内ルールのおすすめを出しています。別の候補がほしいときは「作り直す」を押してください。',
  stale: '条件が変わり、AI が選んだ候補はこの日の上位の候補から外れました。端末内ルールのおすすめを出しています。新しいプランは「作り直す」で作れます。',
};

function AiPlanCard({ busy, summary, usedUp, counts, onRebuild }: {
  busy: boolean; summary?: string; usedUp?: keyof typeof USED_UP_TEXT; counts?: { ai: number; rule: number; dropped: number; stale: number }; onRebuild: () => void;
}) {
  return (
    <section className="reco-ai" data-testid="reco-ai-plan" aria-label="AI プラン" aria-busy={busy}>
      <Card padding={3} variant="purple">
        <div className="ev-body">
          <div className="reco-ai-head">
            <Heading level={3}><span className="with-icon"><AppIcon name="sparkles" size={20} color="accent" />AI プラン</span></Heading>
            <Button label="作り直す" icon={iconEl('refresh', 16)} variant="ghost" isDisabled={busy} onClick={onRebuild} data-testid="reco-ai-regen" />
          </div>
          {busy && !summary ? (
            <Text as="p" size="sm" color="secondary"><span className="with-icon"><Spinner size="sm" />候補から 1 日のプランを作っています…</span></Text>
          ) : usedUp ? (
            <Text as="p" size="sm" textWrap="pretty" data-testid="reco-ai-used-up">
              <span className="with-icon"><AppIcon name="check" size={16} color="accent" />{USED_UP_TEXT[usedUp]}</span>
            </Text>
          ) : (
            <Text as="p" size="sm" textWrap="pretty" data-testid="reco-ai-summary">{summary}</Text>
          )}
          {busy && summary && <Text as="p" size="xsm" color="secondary"><span className="with-icon"><Spinner size="sm" />条件が変わったので作り直しています…</span></Text>}
          {counts && (
            <Text as="p" size="xsm" color="secondary" textWrap="pretty">
              AI が選んだ {counts.ai} 件{counts.rule ? `・空いた時間を端末内ルールで ${counts.rule} 件補完` : ''}{counts.dropped ? `・条件に合わない AI の候補 ${counts.dropped} 件を除外` : ''}{counts.stale ? `・この日の上位の候補から外れた AI の候補 ${counts.stale} 件を省略` : ''}。時間の重なりと会場の移動は端末で確かめています。
            </Text>
          )}
        </div>
      </Card>
    </section>
  );
}

function FixedRow({ e, status, onUndo }: { e: AppEvent; status?: PlanStatus; onUndo: () => void }) {
  const v = venueById(e.venueId);
  return (
    <article className="ev-card planned reco-fixed" data-testid="reco-fixed" data-venue={e.venueId ?? ''}>
      <Card padding={3} variant="blue">
        <div className="ev-body">
          <div className="ev-time">
            <strong>{laTime(startMs(e))}–{laTime(endMs(e))}</strong>
            <Badge variant={status === 'attended' ? 'success' : 'info'} label={status === 'attended' ? '参加済み' : '参加予定'} icon={<AppIcon name="check" size={16} />} />
          </div>
          <Heading level={4} className="ev-title">{e.title}</Heading>
          <div className="ev-where">
            <AppIcon name="pin" size={16} color="secondary" />
            <Text size="sm" color="secondary">{v ? v.short : '会場未設定'}{e.room ? ` · ${e.room}` : ''}</Text>
          </div>
          {status === 'planned' && <Button label="予定を取り消す" icon={iconEl('undo', 16)} variant="ghost" onClick={onUndo} aria-label={`${e.title} の参加予定を取り消す`} />}
        </div>
      </Card>
    </article>
  );
}

function RecoCard({ item, ai, rank, from, onAct, onSwap }: {
  item: ShownAlt; ai: boolean; rank: string; from?: Slot['from']; onAct: (e: AppEvent, s: PlanStatus) => Promise<void>; onSwap?: () => void;
}) {
  const sc = item.sc;
  const e = sc.event;
  const v = venueById(e.venueId);
  // AI plan: the model's (or the rule's) one-line reason; rule plan: up to three reason codes.
  const shown = ai ? [item.reason || sc.reasons.slice(0, 2).map(reasonText).join('・')] : sc.reasons.slice(0, 3).map(reasonText);
  const first = rank === '第1候補';
  return (
    <article className="ev-card reco-card" data-testid="reco-card" data-rank={rank} data-venue={e.venueId ?? ''} data-source={ai ? item.source : 'rule'} data-code={e.code ?? ''} data-event-id={e.id}>
      <Card padding={3} variant={first ? 'default' : 'muted'}>
        <div className="ev-body">
          <div className="ev-time">
            <strong>{laTime(startMs(e))}–{laTime(endMs(e))}</strong>
            <Badge variant={first ? 'info' : 'neutral'} label={rank} icon={first ? <AppIcon name="star" size={16} /> : undefined} />
            {ai && (item.source === 'ai'
              ? <Badge variant="purple" label="AI" icon={<AppIcon name="sparkles" size={16} />} />
              : <Badge variant="neutral" label="ルール" />)}
            {e.label && <Badge label={e.label} />}
            {sc.sponsored && <Badge variant="warning" label="スポンサー" />}
            {e.code && <Text size="sm" color="secondary">{e.code}</Text>}
          </div>
          <Heading level={4} className="ev-title">{e.title}</Heading>
          <div className="ev-where">
            <Badge variant="neutral" label={v ? v.short : '会場未設定'} icon={<AppIcon name="pin" size={16} />} />
            {e.room && <Text size="sm" color="secondary">{e.room}</Text>}
          </div>
          <ul className="reco-reasons" aria-label="おすすめの理由">
            {shown.map((r, i) => (
              <li key={i} className="reco-reason" data-testid="reco-reason">
                <AppIcon name={ai && item.source === 'ai' ? 'sparkles' : 'check'} size={16} color="accent" /><span>{r}</span>
              </li>
            ))}
          </ul>
          {from && (
            <div className={`reco-travel ${from.tight ? 'tight' : ''}`}>
              <AppIcon name="walk" size={16} color={from.tight ? 'warning' : 'secondary'} />
              <Text size="sm" color={from.tight ? 'primary' : 'secondary'}>前の予定から {from.gapMin} 分{from.change ? '・会場移動あり' : '・同じ会場'}{from.tight ? ' (ギリギリ)' : ''}</Text>
            </div>
          )}
          {onSwap && (
            <div className="ev-actions one">
              <Button label="第1候補と入れ替える" icon={iconEl('refresh', 16)} onClick={onSwap} data-testid="reco-swap" aria-label={`${e.title} を第1候補に入れ替える`} />
            </div>
          )}
          <div className="ev-actions two" role="group" aria-label={`${e.title} の参加状況`}>
            <Button label="参加する" icon={iconEl('check', 16)} variant="primary" onClick={() => void onAct(e, 'planned')} />
            <Button label="見送る" icon={iconEl('close', 16)} onClick={() => void onAct(e, 'skipped')} />
          </div>
        </div>
      </Card>
    </article>
  );
}

function PrefsForm({ initial, first, onSave, onLater, memoTerms: savedTerms }: { initial: Prefs; first: boolean; onSave: (p: Prefs) => void; onLater: () => void; memoTerms: string[] }) {
  const [p, setP] = useState(initial);
  // The toggle is local until saved, so read the terms here to show them as soon as it is switched on.
  const [liveTerms, setLiveTerms] = useState<string[] | null>(null);
  useEffect(() => {
    if (!p.useMemo) return setLiveTerms(null);
    let alive = true;
    void loadMemoTerms().then((t) => alive && setLiveTerms(t)).catch(() => alive && setLiveTerms([]));
    return () => { alive = false; };
  }, [p.useMemo]);
  const memoTerms = liveTerms ?? savedTerms;
  const toggle = <K extends 'roles' | 'tracks' | 'types'>(k: K, v: Prefs[K][number]) =>
    setP((x) => ({ ...x, [k]: (x[k] as string[]).includes(v as string) ? (x[k] as string[]).filter((y) => y !== v) : [...(x[k] as string[]), v] }));
  const level = (l: number) => setP((x) => {
    // tap a level to extend the range toward it; tapping an end shrinks it
    if (l < x.levelMin) return { ...x, levelMin: l };
    if (l > x.levelMax) return { ...x, levelMax: l };
    if (l === x.levelMin && x.levelMin < x.levelMax) return { ...x, levelMin: l + 100 };
    if (l === x.levelMax && x.levelMin < x.levelMax) return { ...x, levelMax: l - 100 };
    return { ...x, levelMin: l, levelMax: l };
  });
  const chip = (label: string, on: boolean, onClick: () => void, key?: string) => (
    <ToggleButton key={key ?? label} label={label} isPressed={on} onPressedChange={onClick} />
  );
  const venueOptions = [{ value: '', label: '(指定なし)' }, ...VENUES.map((v) => ({ value: v.id, label: v.name }))];
  return (
    <form className="ev-form reco-prefs" data-testid="reco-onboarding" aria-label="おすすめの条件" onSubmit={(ev) => { ev.preventDefault(); onSave(p); }}>
      <Heading level={3}><span className="with-icon"><AppIcon name="sparkles" size={20} color="accent" />{first ? 'あなたに合うセッションを選びます' : '条件を変更'}</span></Heading>
      <fieldset><legend>役割 (複数選べます)</legend>
        <div className="chips">{ROLES.map((r) => chip(r.label, p.roles.includes(r.id), () => toggle('roles', r.id), r.id))}</div>
      </fieldset>
      <fieldset><legend>興味のあるトラック</legend>
        <div className="chips">{PICKABLE_TRACKS.map((t) => chip(TRACKS[t].ja, p.tracks.includes(t), () => toggle('tracks', t), t))}</div>
      </fieldset>
      <TextInput label="キーワード (空白かカンマ区切り)" value={p.keywords} onChange={(v) => setP({ ...p, keywords: v })} placeholder="例: エージェント, Bedrock, EKS" width="100%" data-testid="reco-keywords" />
      <fieldset><legend>レベル ({p.levelMin} 〜 {p.levelMax})</legend>
        <div className="chips">{LEVELS.map((l) => chip(String(l), l >= p.levelMin && l <= p.levelMax, () => level(l)))}</div>
      </fieldset>
      <fieldset><legend>形式 (未選択はすべて)</legend>
        <div className="chips">{KINDS.map((k) => chip(KIND_LABEL[k], p.types.includes(k), () => toggle('types', k), k))}</div>
      </fieldset>
      <Selector label="会場の希望" options={venueOptions} value={p.venue} onChange={(v) => setP({ ...p, venue: v })} presentation="adaptive" width="100%" />
      <div className="switch-row"><Switch label="スポンサーセッションを下げる" value={p.lowerSponsored} onChange={(v) => setP({ ...p, lowerSponsored: v })} data-testid="reco-sponsored" /></div>
      <div className="switch-row"><Switch label="メモを使う" value={p.useMemo} onChange={(v) => setP({ ...p, useMemo: v })} data-testid="reco-memo" /></div>
      <Text as="p" size="xsm" color="secondary" textWrap="pretty">メモ由来の語は端末内の並べ替えにだけ使い、サーバーには送りません (埋め込みにも AI にも含めません)。{p.useMemo && (memoTerms.length ? ` 使う語: ${memoTerms.join(', ')}` : ' (使える語はまだありません)')}</Text>
      <div className="switch-row"><Switch label="AI で 1 日のプランを作る (Bedrock)" value={p.aiPlan} onChange={(v) => setP({ ...p, aiPlan: v })} data-testid="reco-ai-plan-switch" /></div>
      <Text as="p" size="xsm" color="secondary" textWrap="pretty" data-testid="reco-ai-disclosure">{AI_DISCLOSURE} オフにすると端末内のおすすめだけを使います。</Text>
      <div className="row2">
        <Button label="おすすめを見る" variant="primary" type="submit" data-testid="reco-submit" />
        <Button label={first ? 'あとで変更' : '閉じる'} variant="ghost" onClick={onLater} />
      </div>
    </form>
  );
}
