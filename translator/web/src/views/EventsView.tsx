import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AppEvent, type Fix, type Plan, type PlanStatus, DAYS, TYPE_LABEL, dayOf, deleteUserEvent, deletePlan, endMs, findConflicts, fixFromPosition,
  fromParsed, listPlans, listUserEvents, loadBundled, nextPlan, openFloorMap, openTab, progress, recentCheckin, savePlan,
  saveUserEvent, stampable, startMs,
} from '../lib/events';
import { laDate, laIso, laTime, parseAny } from '../lib/eventsParse';
import { useGeoShare } from '../lib/geoShare';
import { VENUES, venueById } from '../lib/venues';
import { RecommendView } from './RecommendView';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { AppIcon, iconEl } from '../ui/icons';
import { DayTabs } from '../ui/DayTabs';
import './place.css';

const PAGE = 40;
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const dayLabel = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}(${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]})`;
const STATUS_LABEL: Record<PlanStatus | 'none', string> = { none: '未選択', planned: '参加予定', skipped: '見送り', attended: '参加済み (スタンプ済み)' };

export function EventsView() {
  const [base, setBase] = useState<AppEvent[]>([]);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [mine, setMine] = useState<AppEvent[]>([]);
  const [plans, setPlans] = useState<Map<string, Plan>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [day, setDay] = useState(() => {
    const t = laDate(Date.now());
    return DAYS.includes(t) ? t : DAYS[1];
  });
  const [mode, setMode] = useState<'list' | 'reco'>('list');
  const [group, setGroup] = useState<'time' | 'venue'>('time');
  const [venue, setVenue] = useState<string>('all');
  const [q, setQ] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [hideSkipped, setHideSkipped] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [panel, setPanel] = useState<'add' | 'import' | null>(null);
  const [lastStamp, setLastStamp] = useState<string | null>(null);
  const [manualFix, setManualFix] = useState<Fix>();
  const [fixMsg, setFixMsg] = useState<string | null>(null);
  const geo = useGeoShare();

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [b, u, p] = await Promise.all([loadBundled(), listUserEvents(), listPlans()]);
        if (!alive) return;
        setBase(b.events);
        setSources(b.sources);
        setMine(u);
        setPlans(new Map(p.map((x) => [x.eventId, x])));
        setLoaded(true);
        // Events the user added for today (Las Vegas) take priority over the default first day.
        const today = laDate(Date.now());
        if (u.some((e) => dayOf(e) === today)) setDay(today);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const all = useMemo(() => [...base, ...mine], [base, mine]);
  const days = useMemo(() => [...new Set([...DAYS, ...mine.map(dayOf)])].sort(), [mine]);
  useEffect(() => setLimit(PAGE), [day, venue, q, onlyMine, hideSkipped, group]);

  const setStatus = useCallback(async (e: AppEvent, status: PlanStatus, stamp?: { venue?: string; via: NonNullable<Plan['via']> }) => {
    const old = plans.get(e.id);
    const next = nextPlan(old, e.id, status, stamp);
    setPlans((m) => {
      const c = new Map(m);
      if (next) c.set(e.id, next);
      else c.delete(e.id);
      return c;
    });
    try {
      if (next) await savePlan(next);
      else await deletePlan(e.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    if (next?.status === 'attended') setLastStamp(e.id);
  }, [plans]);

  // ---------- where am I ----------
  const gpsFix = geo.last ? fixFromPosition(geo.last) : undefined;
  const checkin = recentCheckin(now);
  const fixes = [gpsFix, manualFix, checkin];
  const ready = useMemo(() => stampable(all, plans, fixes, now), [all, plans, gpsFix?.ts, gpsFix?.venue, manualFix, checkin?.ts, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const readyIds = new Set(ready.map((r) => r.event.id));
  const newest = fixes.filter((f): f is Fix => !!f).sort((a, b) => b.ts - a.ts)[0];

  const checkHere = () => {
    if (!('geolocation' in navigator)) return setFixMsg('この端末は位置情報に対応していません');
    setFixMsg('現在地を確認中…');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setManualFix(fixFromPosition({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), ts: Date.now() }));
        setFixMsg(null);
      },
      (err) => setFixMsg(err.code === err.PERMISSION_DENIED ? '位置情報の使用が許可されていません' : `位置を取得できません (${err.message})`),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };

  // ---------- derived lists ----------
  const conflicts = useMemo(() => findConflicts(all, plans), [all, plans]);
  const prog = useMemo(() => progress(all, plans), [all, plans]);
  const dayEvents = useMemo(() => all.filter((e) => dayOf(e) === day).sort((a, b) => startMs(a) - startMs(b) || a.title.localeCompare(b.title)), [all, day]);
  const search = q.trim().toLowerCase();
  const matching = useMemo(() => dayEvents.filter((e) => {
    const st = plans.get(e.id)?.status;
    if (onlyMine && st !== 'planned' && st !== 'attended') return false;
    if (hideSkipped && st === 'skipped') return false;
    return !search || `${e.title} ${e.room} ${e.code ?? ''}`.toLowerCase().includes(search);
  }), [dayEvents, plans, onlyMine, hideSkipped, search]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of matching) m.set(e.venueId ?? 'none', (m.get(e.venueId ?? 'none') ?? 0) + 1);
    return m;
  }, [matching]);
  const shown = useMemo(() => matching.filter((e) => venue === 'all' || (e.venueId ?? 'none') === venue), [matching, venue]);
  const nextId = useMemo(() => {
    const n = dayEvents.find((e) => plans.get(e.id)?.status === 'planned' && startMs(e) > now);
    return n?.id;
  }, [dayEvents, plans, now]);

  const page = shown.slice(0, limit);
  const groups = useMemo(() => {
    const out: { key: string; title: string; venueId?: string; items: AppEvent[] }[] = [];
    for (const e of page) {
      const key = group === 'venue' ? (e.venueId ?? 'none') : laTime(startMs(e));
      let g = out.find((x) => x.key === key);
      if (!g) {
        g = { key, title: group === 'venue' ? (venueById(e.venueId)?.name ?? '会場未設定') : key, venueId: group === 'venue' ? e.venueId : undefined, items: [] };
        out.push(g);
      }
      g.items.push(e);
    }
    if (group === 'venue') out.sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : VENUES.findIndex((v) => v.id === a.key) - VENUES.findIndex((v) => v.id === b.key)));
    return out;
  }, [page, group]);

  const removeUser = async (e: AppEvent) => {
    await deleteUserEvent(e.id);
    setMine((m) => m.filter((x) => x.id !== e.id));
    setPlans((m) => {
      const c = new Map(m);
      c.delete(e.id);
      return c;
    });
  };

  const addEvents = async (list: AppEvent[]) => {
    for (const e of list) await saveUserEvent(e);
    setMine((m) => [...m, ...list]);
    if (list[0]) setDay(dayOf(list[0]));
    setVenue('all');
    setQ(list.length === 1 ? list[0].title : '');
    setPanel(null);
  };

  return (
    <div className="events">
      <section aria-label="スタンプ帳">
        <Card padding={4} className="stamp-head">
          <div className="stamp-top">
            <Heading level={3} className="stamp-count"><span className="with-icon"><AppIcon name="ticket" size={20} color="accent" /><span data-testid="stamp-count">スタンプ {prog.stamped}/{prog.total}</span></span></Heading>
            <Text size="xsm" color="secondary">予定と参加済みのうち押した数</Text>
          </div>
          {prog.total > 0 && <ProgressBar label="スタンプの進み具合" isLabelHidden value={prog.stamped} max={prog.total} variant="accent" />}
          <StampGrid events={all} plans={plans} last={lastStamp} />
          <div className="badges" role="list" aria-label="会場バッジ">
            {VENUES.map((v) => (
              <span key={v.id} role="listitem" className={`vbadge ${prog.venues.has(v.id) ? 'on' : ''}`} title={v.name} data-done={prog.venues.has(v.id)}>
                <Badge variant={prog.venues.has(v.id) ? 'success' : 'neutral'} label={v.short} icon={<AppIcon name={prog.venues.has(v.id) ? 'medal' : 'pin'} size={16} />} />
              </span>
            ))}
          </div>
          <ul className="ach" aria-label="実績">
            {prog.achievements.map((a) => (
              <li key={a.id} className={a.done ? 'done' : ''} data-done={a.done}>
                <AppIcon name={a.done ? 'trophy' : 'lock'} size={16} color={a.done ? 'success' : 'secondary'} />
                <span>{a.label}</span>
              </li>
            ))}
          </ul>
        </Card>
      </section>

      <section className="here" aria-live="polite">
        <Text size="sm" color="secondary" data-testid="here-status">
          {newest?.venue ? `現在地: ${venueById(newest.venue)?.short ?? ''} (${newest.from === 'checkin' ? 'チェックイン' : 'GPS'})` : newest ? '現在地: 会場の外' : '現在地: 未確認'}
        </Text>
        <Button label="現在地で確認" icon={iconEl('navigate')} onClick={checkHere} data-testid="check-here" />
        {fixMsg && <Text size="sm" color="secondary">{fixMsg}</Text>}
      </section>
      {ready.length > 0 && (
        <div className="stamp-prompt" data-testid="stamp-prompt">
          <Banner status="success" icon={iconEl('ticket')} collapsible={false}
            title={`${ready.length === 1 ? `「${ready[0].event.title}」` : `${ready.length} 件のイベント`}の会場にいます`} description="スタンプを押せます。" />
        </div>
      )}
      {error && <Banner status="error" title="読み込みや保存でエラーが起きました" description={error} collapsible={false} />}

      <SegmentedControl label="表示モード" layout="fill" value={mode} onChange={(v) => setMode(v as 'list' | 'reco')}>
        <SegmentedControlItem value="list" label="一覧" icon={iconEl('calendar', 16)} data-testid="ev-mode-list" />
        <SegmentedControlItem value="reco" label="おすすめ" icon={iconEl('sparkles', 16)} data-testid="ev-mode-reco" />
      </SegmentedControl>
      {mode === 'reco' && (
        <RecommendView events={all} plans={plans} day={day} days={days} dayLabel={dayLabel} onDay={setDay} onStatus={(e, st) => setStatus(e, st)} />
      )}
      {mode === 'list' && (
        <>
      <DayTabs days={days} day={day} dayLabel={dayLabel} onDay={setDay} />

      <div className="ev-tools">
        <TextInput type="search" label="イベントを検索" isLabelHidden startIcon="search" placeholder="タイトル・部屋・コードで検索" value={q} onChange={(v) => setQ(v)} width="100%" data-testid="ev-search" />
        <SegmentedControl label="並べ方" layout="fill" value={group} onChange={(v) => setGroup(v as 'time' | 'venue')}>
          <SegmentedControlItem value="time" label="時間順" icon={iconEl('clock', 16)} data-testid="ev-group-time" />
          <SegmentedControlItem value="venue" label="会場別" icon={iconEl('building', 16)} data-testid="ev-group-venue" />
        </SegmentedControl>
        <div className="chips">
          <ToggleButton label="参加予定のみ" isPressed={onlyMine} onPressedChange={setOnlyMine} data-testid="ev-only-mine" />
          <ToggleButton label="見送りを隠す" isPressed={hideSkipped} onPressedChange={setHideSkipped} data-testid="ev-hide-skipped" />
          <Button label="タイムライン" icon={iconEl('timeline')} variant="ghost" onClick={() => openTab('timeline')} data-testid="ev-timeline" />
          <Button label="追加" icon={iconEl('plus')} variant="ghost" onClick={() => setPanel(panel === 'add' ? null : 'add')} data-testid="ev-add" />
          <Button label="取り込み" icon={iconEl('upload')} variant="ghost" onClick={() => setPanel(panel === 'import' ? null : 'import')} data-testid="ev-import" />
        </div>
      </div>

      {panel === 'add' && <AddForm day={day} onSave={addEvents} onCancel={() => setPanel(null)} />}
      {panel === 'import' && <ImportPanel onSave={addEvents} onCancel={() => setPanel(null)} />}

      <div className="chips venue-chips scroll-row" aria-label="会場で絞り込み">
        <Button label={`すべて ${matching.length}`} variant={venue === 'all' ? 'primary' : 'secondary'} onClick={() => setVenue('all')} />
        {VENUES.map((v) => (
          <Button key={v.id} label={`${v.short} ${counts.get(v.id) ?? 0}`} variant={venue === v.id ? 'primary' : 'secondary'} onClick={() => setVenue(v.id)} isDisabled={!counts.get(v.id) && venue !== v.id} />
        ))}
        {!!counts.get('none') && <Button label={`その他 ${counts.get('none')}`} variant={venue === 'none' ? 'primary' : 'secondary'} onClick={() => setVenue('none')} />}
      </div>

      {!loaded && !error && <p className="empty-line"><span className="with-icon"><Spinner size="sm" />イベントを読み込み中…</span></p>}
      {loaded && !shown.length && <p className="empty-line">この条件のイベントはありません。<br />「追加」か「取り込み」で自分の予定を入れられます。</p>}

      <div className="ev-list">
        {groups.map((g) => (
          <section key={g.key} className="ev-section">
            <div className="ev-group">
              <Heading level={3}>{g.title}</Heading>
              {g.venueId && <Button label="フロア図" icon={iconEl('map')} variant="ghost" onClick={() => openFloorMap(g.venueId!)} />}
            </div>
            {g.items.map((e) => (
              <EventCard key={e.id} e={e} plan={plans.get(e.id)} now={now} isNext={e.id === nextId} canStamp={readyIds.has(e.id)}
                clash={conflicts.get(e.id)} srcUrl={e.url ?? (e.source === 'user' ? undefined : sources[e.source])} onStatus={(s) => setStatus(e, s)}
                onStamp={() => setStatus(e, 'attended', { venue: ready.find((r) => r.event.id === e.id)?.fix.venue, via: ready.find((r) => r.event.id === e.id)?.fix.from === 'checkin' ? 'checkin' : 'geofence' })}
                onRemove={e.source === 'user' ? () => removeUser(e) : undefined} stampedNow={lastStamp === e.id} />
            ))}
          </section>
        ))}
        {shown.length > limit && <Button label={`さらに表示 (残り ${shown.length - limit} 件)`} onClick={() => setLimit(limit + PAGE)} />}
      </div>
        </>
      )}
      <Text as="p" size="xsm" color="secondary" textWrap="pretty" className="ev-note">データ: AWS 公式サイトの公開カタログ (取得 2026-11-22)。日時は現地 (ラスベガス) 時間で、変更される場合があります。</Text>
    </div>
  );
}

function StampGrid({ events, plans, last }: { events: AppEvent[]; plans: Map<string, Plan>; last: string | null }) {
  const byId = new Map(events.map((e) => [e.id, e]));
  const cells = [...plans.values()]
    .filter((p) => p.status !== 'skipped' && byId.has(p.eventId))
    .map((p) => ({ p, e: byId.get(p.eventId)! }))
    .sort((a, b) => startMs(a.e) - startMs(b.e));
  if (!cells.length) return <Text as="p" size="sm" color="secondary" textWrap="pretty">イベントを「参加する」にすると、ここにスタンプ欄が増えます。</Text>;
  const MAX = 24;
  return (
    <div className="stamp-grid" role="list">
      {cells.slice(0, MAX).map(({ p, e }) => (
        <span key={e.id} role="listitem" title={e.title} aria-label={`${p.status === 'attended' ? '押印済み' : '未押印'}: ${e.title}`}
          className={`stamp ${p.status === 'attended' ? 'on' : ''} ${last === e.id ? 'pop' : ''}`} data-stamped={p.status === 'attended'}>
          {p.status === 'attended' && <AppIcon name="ticket" size={20} />}
        </span>
      ))}
      {cells.length > MAX && <Text size="sm" color="secondary">+{cells.length - MAX}</Text>}
    </div>
  );
}

const CARD_VARIANT = { planned: 'blue', attended: 'green', skipped: 'muted' } as const;

function EventCard(props: {
  e: AppEvent; plan?: Plan; now: number; isNext: boolean; canStamp: boolean; stampedNow: boolean; clash?: AppEvent[]; srcUrl?: string;
  onStatus: (s: PlanStatus) => void; onStamp: () => void; onRemove?: () => void;
}) {
  const { e, plan, now } = props;
  const st = plan?.status;
  const running = now >= startMs(e) && now <= endMs(e);
  const v = venueById(e.venueId);
  return (
    <article className={`ev-card ${st ?? ''} ${running ? 'now' : ''}`} data-status={st ?? 'none'} data-testid="event-card">
      <Card padding={3} variant={st ? CARD_VARIANT[st] : 'default'}>
        <div className="ev-body">
          <div className="ev-time">
            <strong>{laTime(startMs(e))}–{laTime(endMs(e))}</strong>
            {running && <Badge variant="error" label="開催中" />}
            {props.isNext && !running && <Badge variant="info" label="次の予定" />}
            <Badge label={e.source === 'user' ? 'マイ予定' : (e.label ?? TYPE_LABEL[e.type])} />
          </div>
          <Heading level={4} className="ev-title">{e.title}</Heading>
          <div className="ev-where">
            <AppIcon name="pin" size={16} color="secondary" />
            <Text size="sm" color="secondary">{v ? v.short : '会場未設定'}{e.room ? ` · ${e.room}` : ''}</Text>
          </div>
          {!!props.clash?.length && (
            <Banner status="warning" title="時間が重なっています" description={props.clash.map((c) => c.title).join(' / ').slice(0, 80)} collapsible={false} data-testid="ev-conflict" />
          )}
          {props.canStamp && st === 'planned' && (
            <Button label="スタンプを押す (この会場にいます)" variant="primary" icon={iconEl('ticket')} onClick={props.onStamp} data-testid="stamp-now" />
          )}
          <div className="ev-actions" role="group" aria-label={`${e.title} の参加状況`}>
            <Button label="参加する" icon={iconEl('check', 16)} variant={st === 'planned' ? 'primary' : 'secondary'} aria-pressed={st === 'planned'} onClick={() => props.onStatus('planned')} />
            <Button label="見送る" icon={iconEl('close', 16)} variant={st === 'skipped' ? 'primary' : 'secondary'} aria-pressed={st === 'skipped'} onClick={() => props.onStatus('skipped')} />
            <Button label="参加済み" icon={iconEl('ticket', 16)} variant={st === 'attended' ? 'primary' : 'secondary'} aria-pressed={st === 'attended'} onClick={() => props.onStatus('attended')} />
          </div>
          <div className="ev-foot">
            <Text size="sm" color={st === 'attended' || st === 'planned' ? 'primary' : 'secondary'} className="ev-state" data-testid="ev-state">
              状態: {STATUS_LABEL[st ?? 'none']}{plan?.via && st === 'attended' ? `・${{ manual: '手動', geofence: '現在地', checkin: 'チェックイン' }[plan.via]}` : ''}
            </Text>
            {props.srcUrl && /^https:\/\//.test(props.srcUrl) && (
              <IconButton icon={iconEl('external')} label={`${e.title} の出典`} variant="ghost" href={props.srcUrl} target="_blank" rel="noopener noreferrer" />
            )}
            {v && <IconButton icon={iconEl('map')} label={`${v.short} のフロア図を開く`} variant="ghost" onClick={() => openFloorMap(v.id)} />}
            {props.onRemove && <IconButton icon={iconEl('trash')} label={`${e.title} を削除`} variant="ghost" onClick={props.onRemove} />}
          </div>
        </div>
      </Card>
    </article>
  );
}

function AddForm({ day, onSave, onCancel }: { day: string; onSave: (e: AppEvent[]) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(day);
  const [start, setStart] = useState('10:00');
  const [end, setEnd] = useState('11:00');
  const [venue, setVenue] = useState('');
  const [room, setRoom] = useState('');
  const [err, setErr] = useState<string | null>(null);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!title.trim()) return setErr('タイトルを入力してください');
    if (!date || !start || !end) return setErr('日付と時間を入力してください');
    if (end <= start) return setErr('終了は開始より後にしてください');
    await onSave([{ ...fromParsed({ title: title.trim(), start: laIso(date, start), end: laIso(date, end), venueId: venue || undefined, room: room.trim() }) }]);
  }
  const venueOptions = [{ value: '', label: '(未設定)' }, ...VENUES.map((v) => ({ value: v.id, label: v.name }))];
  return (
    <form className="ev-form" onSubmit={submit} aria-label="予定を追加">
      <TextInput label="タイトル" value={title} onChange={setTitle} placeholder="例: 同僚とランチ" width="100%" data-testid="add-title" />
      <label className="field">
        <Text type="label">日付 (ラスベガス時間)</Text>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="add-date" />
      </label>
      <div className="row2">
        <label className="field"><Text type="label">開始</Text><input type="time" value={start} onChange={(e) => setStart(e.target.value)} data-testid="add-start" /></label>
        <label className="field"><Text type="label">終了</Text><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="add-end" /></label>
      </div>
      <Selector label="会場" options={venueOptions} value={venue} onChange={setVenue} presentation="adaptive" width="100%" data-testid="add-venue" />
      <TextInput label="部屋・場所" value={room} onChange={setRoom} placeholder="例: Level 2 Hall B" width="100%" data-testid="add-room" />
      {err && <Banner status="error" title={err} collapsible={false} />}
      <div className="row2">
        <Button label="保存" variant="primary" type="submit" data-testid="add-save" />
        <Button label="閉じる" variant="ghost" onClick={onCancel} />
      </div>
    </form>
  );
}

function ImportPanel({ onSave, onCancel }: { onSave: (e: AppEvent[]) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  async function run(source: string) {
    const r = parseAny(source);
    setErrors(r.errors);
    if (!r.events.length) return setMsg(r.errors.length ? null : '取り込めるイベントがありません');
    await onSave(r.events.map(fromParsed));
  }
  return (
    <div className="ev-form">
      <Text as="p" size="sm" color="secondary" textWrap="pretty">1 行 1 件: 「12/2 10:00-11:00 タイトル @Venetian Hall B」。CSV (ヘッダー title,start,end,venue,room) と .ics ファイルも使えます。</Text>
      <TextArea label="貼り付け" rows={5} controlClassName="ta-auto" width="100%" value={text} onChange={setText} placeholder={'12/2 10:00-11:00 AgentCore ワークショップ @Venetian Hall B'} data-testid="import-text" />
      <div className="field">
        <Text type="label">ファイル (.ics / .csv / .txt)</Text>
        <div>
          <Button label="ファイルを選ぶ" icon={iconEl('file')} onClick={() => fileRef.current?.click()} />
        </div>
        <input ref={fileRef} type="file" accept=".ics,.csv,.txt,text/calendar,text/csv,text/plain" hidden data-testid="import-file" aria-label="取り込むファイル"
          onChange={async (e) => { const f = e.target.files?.[0]; if (f) await run(await f.text()); if (fileRef.current) fileRef.current.value = ''; }} />
      </div>
      {msg && <Text size="sm" color="secondary">{msg}</Text>}
      {errors.map((m) => <Banner key={m} status="error" title={m} collapsible={false} />)}
      <div className="row2">
        <Button label="取り込む" variant="primary" onClick={() => run(text)} isDisabled={!text.trim()} data-testid="import-run" />
        <Button label="閉じる" variant="ghost" onClick={onCancel} />
      </div>
    </div>
  );
}
