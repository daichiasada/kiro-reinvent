import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, chat, lookup, recommend, type RecommendResult } from './api';
import { loadErgo, saveErgo } from './ergoPref';
import { toCsv, toIcs } from './exports';
import { loadCatalog, datasetOf, rebuild } from './catalog';
import { CHAT_LIMITS, FORMATS, TRACKS, buildState, remember, emptyMemory, type Memory, type PickerInput } from './core';
import { Chat, type Condition } from './Chat';
import { clearSession, loadSession, saveSession, type Extras } from './memory';
import { toHtml } from './exportHtml';
import { readStateFile } from './importHtml';
import { iconEl } from './ui/icons';
import { Button } from '@astryxdesign/core/Button';
import { CERTS, Form, GOALS, INITIAL, formProblem, formTime, ROLES, SERVICES, YEARS, toInput, type FormState } from './Form';
import { Results } from './Results';
import { ErgoWait } from './ErgoWait';

const SHARE_RE = /^#r=([0-9a-f]{16})$/;

function download(name: string, mime: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Snapshot {
  input: PickerInput;
  form: FormState;
}

/** Form values from a validated input and the extras that live outside it (profile words, typed keywords). */
function formFromParts(i: PickerInput, ex: Extras): FormState {
  const ok = (list: { id: string }[], v: string[]) => v.filter((y) => list.some((x) => x.id === y));
  return {
    ...INITIAL,
    experience: i.experience, goal: i.goal, tracks: i.tracks, formats: i.formats, days: i.days, timeFrom: formTime(i.timeFrom), timeTo: formTime(i.timeTo),
    venues: i.venues, avoid: i.avoid, englishAnxiety: i.englishAnxiety, perDay: i.perDay,
    keywords: ex.keywords,
    role: ok(ROLES, ex.role), years: ok(YEARS, ex.years),
    certs: ex.certs.filter((c) => CERTS.some((x) => x.id === c)),
    services: ex.services.filter((c) => SERVICES.includes(c)),
  };
}
const extrasOf = (f: FormState): Extras => ({ keywords: f.keywords, role: f.role, years: f.years, certs: f.certs, services: f.services });
/** What the chat sees and changes: the form's conditions with only the typed keywords (profile words stay in the form). */
const chatInputOf = (f: FormState): PickerInput => ({ ...toInput(f), keywords: [...f.keywords].slice(0, 200).join('') });
/** Apply the conditions returned by the chat to the form (same state, so both views stay in sync). */
const applyChatInput = (f: FormState, i: PickerInput): FormState => ({
  ...f, experience: i.experience, goal: i.goal, tracks: i.tracks, keywords: i.keywords, formats: i.formats, days: i.days, timeFrom: formTime(i.timeFrom), timeTo: formTime(i.timeTo),
  venues: i.venues, avoid: i.avoid, englishAnxiety: i.englishAnxiety, perDay: i.perDay,
});

const NARROW = '(max-width: 999px)';
const useNarrow = () =>
  useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
const WIDTH_KEY = 'reinvent-picker:panel-width';

/** The conditions the chat remembers (those that differ from the empty form), one chip each. */
function conditionsOf(f: FormState): Condition[] {
  const out: Condition[] = [];
  for (const t of f.tracks) out.push({ id: `track:${t}`, label: TRACKS[t]?.ja ?? t });
  for (const x of f.formats) out.push({ id: `format:${x}`, label: FORMATS.find((y) => y.id === x)?.ja ?? x });
  if (f.keywords.trim()) out.push({ id: 'keywords', label: `キーワード: ${[...f.keywords].slice(0, 20).join('')}` });
  if (f.goal.join() !== INITIAL.goal.join()) out.push({ id: 'goal', label: f.goal.length ? `目的: ${f.goal.map((x) => GOALS.find((g) => g.id === x)?.ja ?? x).join('、')}` : '目的: 指定なし' });
  if (f.avoid.trim()) out.push({ id: 'avoid', label: `避ける: ${[...f.avoid].slice(0, 20).join('')}` });
  if (f.days.join() !== INITIAL.days.join()) out.push({ id: 'days', label: f.days.length ? `日程: ${f.days.length} 日` : '日程: 指定なし' });
  return out;
}
const clearCondition = (f: FormState, id: string): FormState => {
  if (id.startsWith('track:')) return { ...f, tracks: f.tracks.filter((t) => t !== id.slice(6)) };
  if (id.startsWith('format:')) return { ...f, formats: f.formats.filter((t) => t !== id.slice(7)) };
  if (id === 'keywords') return { ...f, keywords: '' };
  if (id === 'goal') return { ...f, goal: [...INITIAL.goal] };
  if (id === 'avoid') return { ...f, avoid: '' };
  if (id === 'days') return { ...f, days: [...INITIAL.days] };
  return f;
};

function errorView(e: ApiError) {
  if (e.kind === 'rate_limited') {
    const min = e.retryAfterSec ? Math.max(1, Math.ceil(e.retryAfterSec / 60)) : null;
    return { title: '混み合っています', description: `${e.message}${min ? ` 約 ${min} 分後にもう一度お試しください。` : ''}` };
  }
  if (e.kind === 'busy') return { title: '混み合っています', description: e.message };
  if (e.kind === 'not_found') return { title: '共有された結果が見つかりません', description: e.message };
  if (e.kind === 'timeout') return { title: 'ERGOが時間内に終わりませんでした', description: e.message };
  if (e.kind === 'network') return { title: '通信できませんでした', description: e.message };
  return { title: 'おすすめを作れませんでした', description: e.message };
}

export function App() {
  // Session memory: restored from sessionStorage (same tab, survives reload, gone when the tab closes).
  const [initial] = useState(() => loadSession());
  const [form, setForm] = useState<FormState>(() => (initial ? formFromParts(initial.input, initial.extras) : INITIAL));
  const [memory, setMemory] = useState<Memory>(() => initial?.memory ?? emptyMemory());
  const [quick, setQuick] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [chatFallback, setChatFallback] = useState(false);
  const [chatPending, setChatPending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const narrow = useNarrow();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fabRef = useRef<HTMLSpanElement>(null);
  const opened = useRef(false);
  const formRef = useRef(form);
  const memRef = useRef(memory);
  formRef.current = form;
  memRef.current = memory;
  const chatCtl = useRef<AbortController | null>(null);
  const [result, setResult] = useState<RecommendResult | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(false);
  /** ERGO mode (per request; the choice is a single boolean kept in localStorage, never from the URL). */
  const [ergo, setErgo] = useState(loadErgo);
  const [waitErgo, setWaitErgo] = useState(false);
  const ergoRef = useRef(ergo);
  ergoRef.current = ergo;
  const [chatErgoNotice, setChatErgoNotice] = useState<string | null>(null);
  const changeErgo = (v: boolean) => {
    setErgo(v);
    saveErgo(v);
  };
  const [share, setShare] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [note, setNote] = useState<{ kind: 'error' | 'warning' | 'success'; title: string; lines: string[] } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const snapRef = useRef<Snapshot | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLElement>(null);

  const run = useCallback(async (job: (s: AbortSignal) => Promise<RecommendResult>, withErgo = false) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setLoading(true);
    setWaitErgo(withErgo);
    setError(null);
    setShare('idle');
    try {
      const r = await job(c.signal);
      if (c.signal.aborted) return;
      setResult(r);
      if (snapRef.current) setSnap(snapRef.current);
      requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setResult(null);
      setError(e instanceof ApiError ? e : new ApiError('server', 'おすすめを作れませんでした。'));
    } finally {
      if (ctl.current === c) {
        setLoading(false);
        setWaitErgo(false);
      }
    }
  }, []);

  useEffect(() => {
    saveSession({ memory, input: chatInputOf(form), extras: extrasOf(form) });
  }, [memory, form]);

  /** `mode` is the model for this one request (the ERGO switch unless the caller says otherwise, e.g. the quick Nova button). */
  const makeRecommend = (f: FormState, mode: 'default' | 'ergo' = ergoRef.current ? 'ergo' : 'default') => {
    snapRef.current = { input: toInput(f), form: f };
    setNote(null);
    void run((s) => recommend(snapRef.current!.input, { mode, signal: s }), mode === 'ergo');
  };

  /** Stop waiting for ERGO and go back to the form with the input intact. */
  const cancelErgo = () => {
    ctl.current?.abort();
    setLoading(false);
    setWaitErgo(false);
    setFormOpen(true);
  };
  /** Abort the ERGO request and send the same input as a default request. */
  const quickDefault = () => {
    makeRecommend(snapRef.current?.form ?? formRef.current, 'default');
  };

  const sendChat = async (text: string): Promise<boolean> => {
    chatCtl.current?.abort();
    const c = new AbortController();
    chatCtl.current = c;
    setChatPending(true);
    setChatError(null);
    const f = formRef.current;
    const m = memRef.current;
    try {
      const r = await chat({ state: { input: chatInputOf(f), summary: m.summary, turns: m.turns, turnCount: m.turnCount }, message: text }, { mode: ergoRef.current ? 'ergo' : 'default', signal: c.signal });
      if (c.signal.aborted) return true;
      setChatErgoNotice(r.ergo?.notice ?? null);
      const nf = applyChatInput(f, r.input);
      setForm(nf);
      setMemory(remember(m, text, r.reply, r.summary));
      setQuick(r.quickReplies);
      setReady(r.ready);
      setChatFallback(r.mode === 'fallback');
      // Adjusting after results: a changed condition re-runs the recommendation with the same form state.
      if (result && r.changed.length > 0 && r.ready) makeRecommend(nf);
      return true;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return true;
      setChatError(e instanceof ApiError ? errorView(e).description : '返信を作れませんでした。もう一度お試しください。');
      return false;
    } finally {
      if (chatCtl.current === c) setChatPending(false);
    }
  };

  const stopChat = () => {
    chatCtl.current?.abort();
    setChatPending(false);
  };

  /** Drop the last exchange and ask again. Resolves with the text when the new request failed (the caller puts it back in the composer). */
  const regenerate = async (): Promise<string | null> => {
    const m = memRef.current;
    const t = m.turns;
    if (t.length < 2 || t[t.length - 1].role !== 'assistant' || t[t.length - 2].role !== 'user') return null;
    const text = t[t.length - 2].text;
    const next = { ...m, turns: t.slice(0, -2), turnCount: Math.max(0, m.turnCount - 1) };
    memRef.current = next;
    setMemory(next);
    return (await sendChat(text)) ? null : text;
  };

  const openChat = () => (narrow ? setDrawerOpen(true) : setCollapsed(false));
  const closeChat = () => (narrow ? setDrawerOpen(false) : setCollapsed(true));
  const panelHidden = narrow ? !drawerOpen : collapsed;
  useEffect(() => {
    // Focus: composer on open, the floating toggle on close (not on first render).
    if (!opened.current) {
      opened.current = true;
      return;
    }
    if (panelHidden) fabRef.current?.querySelector('button')?.focus();
    else inputRef.current?.focus();
  }, [panelHidden]);
  useEffect(() => {
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);
  useEffect(() => {
    try {
      const w = Number(window.sessionStorage.getItem(WIDTH_KEY));
      if (w >= 380 && w <= 640) document.documentElement.style.setProperty('--panel-w', `${Math.min(w, Math.max(380, window.innerWidth * 0.5))}px`);
    } catch { /* ignore */ }
    const clamp = () => {
      const cur = parseFloat(document.documentElement.style.getPropertyValue('--panel-w'));
      const cap = Math.max(380, window.innerWidth * 0.5);
      if (cur > cap) document.documentElement.style.setProperty('--panel-w', `${Math.floor(cap)}px`);
    };
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, []);
  const setWidth = (px: number) => {
    document.documentElement.style.setProperty('--panel-w', `${px}px`);
    try { window.sessionStorage.setItem(WIDTH_KEY, String(px)); } catch { /* ignore */ }
  };

  const resetSession = () => {
    chatCtl.current?.abort();
    ctl.current?.abort();
    clearSession();
    setForm(INITIAL);
    setMemory(emptyMemory());
    setQuick([]);
    setReady(false);
    setChatFallback(false);
    setChatErgoNotice(null);
    setChatPending(false);
    setChatError(null);
    setResult(null);
    setSnap(null);
    snapRef.current = null;
    setError(null);
    setLoading(false);
    setNote(null);
    window.history.replaceState(null, '', window.location.pathname);
  };

  const saveHtml = async () => {
    if (!result || !snap) return;
    const cat = await loadCatalog();
    const st = buildState({
      input: snap.input,
      form: { keywords: snap.form.keywords, role: snap.form.role, years: snap.form.years, certs: snap.form.certs, services: snap.form.services },
      result,
      dataset: datasetOf(cat),
      chat: { turns: memory.turns, summary: memory.summary, turnCount: memory.turnCount },
    });
    download('reinvent2026-sessions.html', 'text/html;charset=utf-8', toHtml(st, rebuild(cat, st.result!).days));
  };

  const saveJson = async () => {
    const cat = await loadCatalog();
    const src = result && snap ? snap : { input: chatInputOf(form), form };
    const st = buildState({
      input: src.input,
      form: { keywords: src.form.keywords, role: src.form.role, years: src.form.years, certs: src.form.certs, services: src.form.services },
      result: result && snap ? result : null,
      dataset: datasetOf(cat),
      chat: { turns: memory.turns, summary: memory.summary, turnCount: memory.turnCount },
    });
    download('reinvent2026-picker.json', 'application/json;charset=utf-8', JSON.stringify(st, null, 2));
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    chatCtl.current?.abort();
    setChatPending(false);
    const r = await readStateFile(file);
    if (!r.ok) {
      setNote({ kind: 'error', title: 'ファイルを取り込めませんでした', lines: [r.error] });
      return;
    }
    const cat = await loadCatalog();
    const st = r.state;
    const lines = [...r.warnings];
    if (st.dataset.eventsHash && st.dataset.eventsHash !== cat.hash) lines.push('セッション一覧のデータがこのファイルの作成時と異なります。見つからないセッションは除きました。');
    const f = formFromParts(st.input, st.form);
    setMemory({ summary: st.chat.summary, turns: st.chat.turns.slice(-CHAT_LIMITS.recentTurns), turnCount: st.chat.turnCount ?? 0 });
    setQuick([]);
    setReady(false);
    setChatError(null);
    setForm(f);
    setSnap({ input: st.input, form: f });
    ctl.current?.abort();
    setLoading(false);
    setError(null);
    setShare('idle');
    if (st.result) {
      const { days, skipped } = rebuild(cat, st.result);
      if (skipped) lines.push(`${skipped} 件のセッションは一覧に見つからず、除きました。`);
      setResult({ ok: true, mode: st.result.mode, fallbackReason: null, congested: false, cached: false, summary: st.result.summary, days, dropped: 0, inputHash: st.result.inputHash, ...(st.result.model ? { model: st.result.model } : {}) });
    } else setResult(null);
    window.history.replaceState(null, '', window.location.pathname);
    setNote({ kind: lines.length ? 'warning' : 'success', title: lines.length ? '取り込みました (確認事項があります)' : '取り込みました。条件と結果を元に戻しました', lines });
  };

  // A share link carries only a hash of the normalized input; the server resolves it from its 7-day cache.
  useEffect(() => {
    const m = SHARE_RE.exec(window.location.hash);
    if (m) {
      snapRef.current = null;
      void run((s) => lookup(m[1], s));
    }
  }, [run]);

  const shareUrl = result ? `${window.location.origin}${window.location.pathname}#r=${result.inputHash}` : '';

  return (
    <>
    <main className="workspace" inert={narrow && drawerOpen}>
      <header className="top">
        <Stack gap={1}>
          <Heading level={1}>re:Invent 2026 セッションピッカー</Heading>
          <Text color="secondary">条件を入れると、英語のセッション一覧から合うものを日ごと・時間帯ごとに日本語で選びます。認証は不要です。</Text>
        </Stack>
        <section
          aria-label="JSON / HTML の取り込みと保存"
          className={`drop no-print${dragging ? ' over' : ''}`}
          data-testid="drop"
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void importFile(e.dataTransfer.files[0]); }}
        >
          <Button label="JSON で保存" icon={iconEl('download')} variant="secondary" size="sm" tooltip="条件、チャット、結果 (あれば) を JSON ファイルに保存します" onClick={() => void saveJson()} data-testid="export-json" />
          <Button label="取り込んで再開" icon={iconEl('upload')} variant="secondary" size="sm" tooltip="保存した JSON または HTML を選びます。ここにドロップしても読み込めます" onClick={() => fileRef.current?.click()} data-testid="import-html" />
          <Text type="supporting" className="drop-note" data-testid="json-note">保存するファイルにはチャットの内容 (会話と要約) が含まれます。共有する前に確認してください。</Text>
          <input ref={fileRef} type="file" accept=".json,.html,application/json,text/html" hidden data-testid="import-file" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
        </section>
      </header>

      <section className="side" aria-label="条件フォーム">
        <Card padding={4}>
          <Stack gap={4}>
            <Button
              label={formOpen ? '条件フォームを閉じる' : '条件フォームを開く'}
              icon={iconEl('sliders')}
              variant="secondary"
              onClick={() => setFormOpen((o) => !o)}
              aria-expanded={formOpen}
              data-testid="form-toggle"
            />
            {formOpen ? <Form value={form} onChange={setForm} onSubmit={() => makeRecommend(form)} isLoading={loading} ergo={ergo} onErgoChange={changeErgo} /> : null}
          </Stack>
        </Card>
      </section>

      <section className="main" aria-label="おすすめの結果" aria-live="polite" ref={resultsRef}>
        {note ? (
          <Banner status={note.kind === 'success' ? 'success' : note.kind} collapsible={false} title={note.title} description={note.lines.join(' ')} data-testid={`import-${note.kind}`} />
        ) : null}
        {loading && waitErgo ? <ErgoWait onCancel={cancelErgo} onQuick={quickDefault} /> : null}
        {loading && !waitErgo ? (
          <Card padding={6}>
            <Stack align="center" gap={2}>
              <Spinner size="lg" label="おすすめを作っています (数秒かかります)" />
            </Stack>
          </Card>
        ) : null}
        {error && !loading ? <Banner status={error.kind === 'rate_limited' || error.kind === 'busy' ? 'warning' : 'error'} collapsible={false} {...errorView(error)} data-testid="error" /> : null}
        {result && !loading ? (
          <Results
            result={result}
            shareUrl={shareUrl}
            shareState={share}
            onCsv={() => download('reinvent2026-sessions.csv', 'text/csv;charset=utf-8', toCsv(result.days))}
            htmlNote={memory.turns.length || memory.summary ? '保存する HTML にはチャットの内容 (会話と要約) が含まれます。共有する前に確認してください。' : undefined}
            htmlDisabled={!snap}
            onHtml={() => void saveHtml()}
            onIcs={() => download('reinvent2026-sessions.ics', 'text/calendar;charset=utf-8', toIcs(result.days))}
            onPrint={() => window.print()}
            onShare={() => {
              history.replaceState(null, '', `#r=${result.inputHash}`);
              navigator.clipboard.writeText(shareUrl).then(
                () => setShare('copied'),
                () => setShare('failed'),
              );
            }}
          />
        ) : null}
        {!result && !error && !loading ? (
          <Card padding={6}>
            <Stack gap={2}>
              <Heading level={2}>使い方</Heading>
              <Text>チャットで知りたいことを伝えるか、「条件フォームを開く」で条件を選んで「おすすめを出して」を押すと、日ごと・時間帯ごとに第 1 候補と第 2 候補を表示します。結果は CSV と ICS で保存でき、共有リンクでも見せられます。</Text>
              <Text type="supporting">分野を選ぶか、知りたいことを短く書くだけで使えます。英語に自信がない場合は、手を動かす形式を優先します。</Text>
            </Stack>
          </Card>
        ) : null}
      </section>

      <footer className="foot">
        <Stack gap={1}>
          <Text type="supporting">
            セッション情報は AWS re:Invent 2026 の公式カタログ (
            <Link href="https://registration.awsevents.com" isExternalLink>
              registration.awsevents.com
            </Link>
            、
            <Link href="https://aws.amazon.com/events/reinvent/agenda" isExternalLink>
              aws.amazon.com/events/reinvent/agenda
            </Link>
            ) から 2026-11-22 に取得しました。時刻はラスベガス現地時間 (PST) です。説明文と登壇者の情報は取得していません。
          </Text>
          <Text type="supporting">日本語の題名は Amazon Nova による機械翻訳で、英語の原題を併記しています。おすすめは目安です。申し込みや最新の日程は公式の予約ページで確認してください。</Text>
          <Text type="supporting">本サイトは非公式で、AWS とは関係ありません。AWS と re:Invent は Amazon.com, Inc. またはその関連会社の商標です。検索エンジンには登録されません。</Text>
        </Stack>
      </footer>
    </main>
    <Chat
      turns={memory.turns}
      summary={memory.summary}
      turnCount={memory.turnCount}
      pending={chatPending}
      error={chatError}
      quickReplies={quick}
      ready={ready}
      fallback={chatFallback}
      ergo={ergo}
      ergoNotice={chatErgoNotice}
      recommending={loading}
      hasResult={!!result}
      conditions={conditionsOf(form)}
      drawer={narrow}
      hidden={panelHidden}
      inputRef={inputRef}
      onSend={sendChat}
      onRegenerate={regenerate}
      onStop={stopChat}
      onRecommend={() => {
        const p = formProblem(form);
        if (p) setChatError(p);
        else {
          setChatError(null);
          if (narrow) setDrawerOpen(false); // on a phone the drawer covers the page: show the answer
          makeRecommend(form);
        }
      }}
      onReset={resetSession}
      onClearCondition={(id) => setForm((f) => clearCondition(f, id))}
      onClose={closeChat}
      onWidth={setWidth}
    />
    {narrow && drawerOpen ? <button type="button" className="chat-backdrop" aria-label="チャットを閉じる" tabIndex={-1} onClick={closeChat} /> : null}
    {panelHidden ? (
      <span className="chat-fab no-print" ref={fabRef}>
        <Button label="チャットを開く" tooltip="チャットを開く" icon={iconEl('message')} variant="primary" onClick={openChat} aria-controls="chat-panel" aria-expanded={false} data-testid="chat-toggle" />
      </span>
    ) : null}
    </>
  );
}

