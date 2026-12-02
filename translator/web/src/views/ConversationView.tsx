import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { AppIcon, iconEl } from '../ui/icons';
import './talk.css';
import { autoSpeech, buttonLang, loadConvSettings, saveConvSettings, wantsKatakana, type ConvLayout, type ConvSettings, type ReplyStyle } from '../lib/convSettings';
import { autoTitleSession } from '../lib/convTitle';
import { newId } from '../lib/db';
import { appendConvItem, CONV_SILENCE_MS } from '../lib/history';
import { useLiveTranslate, useTranscriber, useWakeLock, type ListenState, type Utterance } from '../lib/hooks';
import type { Lang, ListenMode, TranscriptEvent } from '../lib/transcribe';
import { speak, stopSpeaking } from '../lib/tts';
import { katakanaReading } from '../voice/pronounce';

// The history sheet loads on first open, keeping it out of the first-paint bundle.
const ConvHistory = lazy(() => import('./ConvHistory').then((m) => ({ default: m.ConvHistory })));

const PHRASES = [
  'すみません、英語が得意ではないので翻訳アプリを使っています。',
  'もう一度ゆっくり話してもらえますか?',
  'このセッションの会場はどこですか?',
  '写真を撮ってもらえますか?',
];

const TEXT = {
  'ja-JP': { tap: 'タップして日本語で話す', listening: '聞き取り中… もう一度タップで停止', empty: '下のボタンを押して話しかけてください', who: 'あなた', failed: '(翻訳できませんでした)' },
  'en-US': { tap: 'Tap to speak English', listening: 'Listening… tap again to stop', empty: "Hi! I'm using a translator app. Tap the button and speak to me.", who: 'Them', failed: '(Translation failed)' },
} as const;

/** After release the stream stays open at least this long (trailing silence lets Transcribe settle the last words). */
export const PTT_GRACE_MS = 600;
/** ...and, while a sentence is still unfinished (partial result only), at most this long. Closing the stream does not make Transcribe finalize. */
export const PTT_MAX_WAIT_MS = 3000;

/**
 * Push-to-talk for 「自分が話す」: Japanese is listened to only while the button is held.
 * Release (pointer up/cancel, lost capture, key up, blur, page hidden) closes the stream once the last sentence is final:
 * after PTT_GRACE_MS if no partial result is open, otherwise when its final result arrives, at most PTT_MAX_WAIT_MS later
 * (then the partial text is committed as the final one). Still 'connecting' on release: cancel at once, nothing was said.
 * A new press inside the grace window keeps the same session.
 * `pending` holds the open partial results by id; stopping only closes the mic, results in flight are still translated.
 */
function usePushToTalk(t: ReturnType<typeof useTranscriber>, lang: ListenMode, pending: React.RefObject<Map<string, TranscriptEvent>>, commit: (e: TranscriptEvent) => void) {
  const tRef = useRef(t);
  tRef.current = t;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const held = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancelTimer = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };

  const press = useCallback(() => {
    if (held.current) return;
    held.current = true;
    const cur = tRef.current;
    if (timer.current && cur.mode === lang && cur.state !== 'error') {
      cancelTimer(); // pressed again during the grace window: keep the running session
      return;
    }
    cancelTimer();
    pending.current.clear();
    void cur.start(lang); // also replaces a live auto / 相手が話す session
  }, [lang, pending]);

  const release = useCallback((immediate = false) => {
    if (!held.current) return;
    held.current = false;
    cancelTimer();
    if (immediate || tRef.current.state !== 'live') {
      tRef.current.stop(); // connecting: cancel cleanly, the mic is closed when the connection returns
      return;
    }
    const at = Date.now();
    const tick = () => {
      timer.current = undefined;
      if (held.current) return;
      const age = Date.now() - at;
      if (age < PTT_GRACE_MS || (pending.current.size > 0 && age < PTT_MAX_WAIT_MS)) {
        timer.current = setTimeout(tick, 100);
        return;
      }
      pending.current.forEach((e) => commitRef.current(e)); // the last sentence never got its final result
      pending.current.clear();
      tRef.current.stop();
    };
    timer.current = setTimeout(tick, 100);
  }, [pending]);

  useEffect(() => {
    const onHide = () => document.hidden && release(true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      cancelTimer();
    };
  }, [release]);

  const isKey = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter';
  return {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable: pointerup still ends it */ }
      press();
    },
    onPointerUp: () => release(),
    onPointerCancel: () => release(),
    onLostPointerCapture: () => release(),
    onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
    onKeyDown: (e: KeyboardEvent) => {
      if (!isKey(e)) return;
      e.preventDefault();
      if (!e.repeat) press();
    },
    onKeyUp: (e: KeyboardEvent) => { if (isKey(e)) release(); },
    onBlur: () => release(),
  };
}

/**
 * 会話タブ. Default 'solo' layout: 浅田 holds the phone, one timeline and two big buttons (相手が話す / 自分が話す).
 * The 'facing' layout (top half upside down for the person across) stays selectable in 会話の設定.
 */
export function ConversationView() {
  const [cs, setCs] = useState(loadConvSettings);
  const update = (c: Partial<ConvSettings>) => setCs(saveConvSettings(c));
  // 英語を読み上げ: what the partner needs to hear. The partner's Japanese is only read when readPartnerJa is on,
  // because the mic is muted while TTS plays. Japanese can still be played with each bubble's replay button.
  const [tts, setTts] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [show, setShow] = useState<Utterance | null>(null);
  const kana = useKatakana();
  const rec = useConvRecorder();
  const live = useLiveTranslate({
    onFinal: (u) => {
      rec.record(u);
      const say = autoSpeech(u, cs, tts);
      if (say) speak(say.text, say.lang);
      if (wantsKatakana(u, cs)) kana.fetch(u.id, u.translated);
    },
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyUsed, setHistoryUsed] = useState(false);
  const startNew = () => {
    rec.end();
    live.clear();
  };
  const pending = useRef(new Map<string, TranscriptEvent>());
  const t = useTranscriber((e) => {
    if (e.partial) pending.current.set(e.id, e);
    else pending.current.delete(e.id);
    live.push(e);
  });
  useWakeLock(t.state !== 'idle');

  const toggle = (m: ListenMode) => (t.mode === m ? t.stop() : void t.start(m));
  const solo = cs.layout === 'solo';
  const hold = usePushToTalk(t, 'ja-JP', pending, (e) => live.push({ ...e, partial: false }));

  const saved = (
    <span className="with-icon conv-saved" data-testid="conv-saved">
      <AppIcon name="lock" size={16} />
      <Text size="sm" color="secondary">{rec.id ? 'このスマホに保存中' : 'このスマホに保存'}</Text>
    </span>
  );
  const bar = (
    <div className="conv-bar">
      {solo && saved}
      {!solo && (
        <ToggleButton
          label={t.mode === 'auto' ? '自動検出中' : '自動 (日英)'}
          icon={iconEl(t.mode === 'auto' ? 'mic' : 'translate')}
          isPressed={t.mode === 'auto'}
          onPressedChange={() => toggle('auto')}
          data-testid="conv-auto"
        />
      )}
      <ToggleButton
        label={tts ? '英語を読み上げ ON' : '英語を読み上げ OFF'}
        icon={iconEl(tts ? 'volume' : 'volumeOff')}
        isIconOnly
        isPressed={tts}
        onPressedChange={() => { if (tts) stopSpeaking(); setTts(!tts); }}
        data-testid="conv-tts"
      />
      <span className="conv-bar-end">
        <IconButton label="会話の設定" icon={iconEl('settings')} onClick={() => setSettingsOpen(true)} data-testid="conv-settings" />
        <IconButton label="会話の履歴" icon={iconEl('history')} onClick={() => { setHistoryUsed(true); setHistoryOpen(true); }} data-testid="conv-history-open" />
      </span>
    </div>
  );
  const overlays = (
    <>
      {historyUsed && (
        <Suspense fallback={null}>
          <ConvHistory isOpen={historyOpen} onOpenChange={setHistoryOpen} onNew={startNew} onDeleted={(id) => id === rec.id && rec.end()} />
        </Suspense>
      )}
      <SettingsSheet isOpen={settingsOpen} onOpenChange={setSettingsOpen} settings={cs} onChange={update} />
      <ShowCard item={show} onClose={() => setShow(null)} />
      {t.error && (
        <Banner status="error" title="音声認識でエラーが起きました" description={t.error} container="section" collapsible={false} />
      )}
    </>
  );

  if (solo) {
    return (
      <div className="conv solo">
        <SoloTimeline items={live.items} replyStyle={cs.replyStyle} kana={kana.map} onShow={setShow} />
        {bar}
        {overlays}
        <footer className="solo-foot">
          <Composer onSend={(text) => live.addText(text, 'ja-JP')} />
          <TalkButton who="auto" isLive={t.mode === 'auto'} state={t.state} level={t.level} onPress={() => toggle('auto')} />
          <div className="talk-btns">
            {(['partner', 'me'] as const).map((who) => {
              const lang = buttonLang(who);
              return who === 'me'
                ? <TalkButton key={who} who={who} isLive={t.mode === lang} state={t.state} level={t.level} hold={hold} />
                : <TalkButton key={who} who={who} isLive={t.mode === lang} state={t.state} level={t.level} onPress={() => toggle(lang)} />;
            })}
          </div>
        </footer>
      </div>
    );
  }

  return (
    <div className="conv">
      <Half lang="en-US" items={live.items} mode={t.mode} state={t.state} level={t.level} onMic={() => toggle('en-US')} flipped />
      {bar}
      {overlays}
      <Half lang="ja-JP" items={live.items} mode={t.mode} state={t.state} level={t.level} onMic={() => toggle('ja-JP')}>
        {saved}
        <Composer onSend={(text) => live.addText(text, 'ja-JP')} />
      </Half>
    </div>
  );
}

type Kana = { state: 'loading' | 'done' | 'failed'; text: string };

/** Katakana readings of 浅田's English (replyStyle 'self'), keyed by utterance id. Requests are aborted on unmount. */
function useKatakana() {
  const [map, setMap] = useState<Record<string, Kana>>({});
  const pending = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = pending.current;
    return () => set.forEach((a) => a.abort());
  }, []);
  const put = (id: string, k: Kana) => setMap((m) => ({ ...m, [id]: k }));
  const fetch = (id: string, english: string) => {
    const ac = new AbortController();
    pending.current.add(ac);
    put(id, { state: 'loading', text: '' });
    katakanaReading(english, ac.signal)
      .then((text) => put(id, text ? { state: 'done', text } : { state: 'failed', text: '' }))
      .catch((err) => {
        if (!ac.signal.aborted) console.warn('katakana failed', err);
        put(id, { state: 'failed', text: '' });
      })
      .finally(() => pending.current.delete(ac));
  };
  return { map, fetch };
}

/** Solo layout: one chronological, unflipped list. Japanese is large for 浅田, English large on his own lines. */
function SoloTimeline(props: { items: Utterance[]; replyStyle: ReplyStyle; kana: Record<string, Kana>; onShow: (u: Utterance) => void }) {
  const { items } = props;
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [items, props.kana]);

  return (
    <ol className="bubbles solo-list" ref={listRef} data-testid="conv-timeline" aria-label="会話">
      {items.length === 0 && (
        <li className="empty-note">
          <Text color="secondary" textWrap="pretty">「会話する」を押して、日本語か英語で話してください。</Text>
          <Text size="sm" color="secondary">自分が話す: 押している間だけ</Text>
        </li>
      )}
      {items.map((u) => {
        const own = u.lang === 'ja-JP';
        // A failed final never shows a translation (an earlier partial one would look complete).
        const tr = u.failed ? TEXT['ja-JP'].failed : u.translated;
        const k = props.kana[u.id];
        const done = !u.partial && !u.failed && !!u.translated;
        return (
          <li key={u.id} className={`bubble ${own ? 'own' : 'theirs'} ${u.partial ? 'partial' : ''}`} data-testid="conv-item">
            <span className="who">{own ? '自分' : '相手'}</span>
            <p className="main" lang={own && !u.failed ? 'en' : 'ja'}>{tr || '…'}</p>
            {own && props.replyStyle === 'self' && k && k.state !== 'failed' && (
              <p className="kana" data-testid="conv-kana">{k.state === 'loading' ? '読み方を作成中…' : k.text}</p>
            )}
            <p className="sub" lang={own ? 'ja' : 'en'}>{u.original}</p>
            {done && own && (
              <span className="bubble-actions">
                <Button label="読み上げ" icon={iconEl('volume')} size="sm" onClick={() => speak(u.translated, 'en-US')} data-testid="conv-speak-en" />
                <Button label="相手に見せる" icon={iconEl('eye')} size="sm" onClick={() => props.onShow(u)} data-testid="conv-show" />
              </span>
            )}
            {done && !own && (
              <span className="replay">
                <IconButton label="もう一度再生" icon={iconEl('volume')} size="sm" onClick={() => speak(u.translated, 'ja-JP')} />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

type Hold = ReturnType<typeof usePushToTalk>;

function TalkButton(props: { who: 'auto' | 'partner' | 'me'; isLive: boolean; state: ListenState; level: number; onPress?: () => void; hold?: Hold }) {
  const { who, isLive } = props;
  const name = who === 'auto' ? '会話する' : who === 'partner' ? '相手が話す' : '自分が話す';
  const lang = who === 'auto' ? '(自動判定)' : who === 'partner' ? '(英語)' : '(長押し)';
  const busy = isLive && props.state === 'connecting';
  return (
    <button
      type="button"
      className={`talk ${who} ${isLive ? 'live' : ''}`}
      style={{ ['--level' as string]: isLive ? props.level : 0 }}
      onClick={props.onPress}
      {...props.hold}
      aria-pressed={isLive}
      data-testid={`conv-btn-${who}`}
    >
      <span className="talk-head">
        <span className="talk-icon">{busy ? <Spinner size="md" shade="inherit" /> : <AppIcon name={isLive ? 'stop' : 'mic'} size={20} />}</span>
        <span className="talk-main">{name} {lang}</span>
      </span>
      {isLive && <span className="talk-sub">{busy ? '接続中…' : who === 'me' ? '聞き取り中 (離すと終了)' : '聞き取り中 (タップで停止)'}</span>}
    </button>
  );
}

function SettingsSheet(props: { isOpen: boolean; onOpenChange: (o: boolean) => void; settings: ConvSettings; onChange: (c: Partial<ConvSettings>) => void }) {
  const s = props.settings;
  return (
    <BottomSheet isOpen={props.isOpen} onOpenChange={props.onOpenChange} label="会話の設定" height="hug" padding={4}>
      <div className="sheet-col" data-testid="conv-settings-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="settings" size={20} color="accent" />会話の設定</span></Heading>
        <Text size="sm" weight="semibold">画面</Text>
        <SegmentedControl label="画面" size="lg" layout="fill" value={s.layout} onChange={(v) => props.onChange({ layout: v as ConvLayout })} data-testid="conv-layout">
          <SegmentedControlItem value="solo" label="ひとりで操作" data-testid="conv-layout-solo" />
          <SegmentedControlItem value="facing" label="向かい合わせ" data-testid="conv-layout-facing" />
        </SegmentedControl>
        <Text size="sm" color="secondary" textWrap="pretty">
          {s.layout === 'solo' ? '「会話する」を押すと日本語と英語を自動で判定します。下の 2 つのボタンで言語を決めることもできます。' : '上半分が相手向きに逆さになり、相手が自分のボタンを押します。'}
        </Text>
        <Text size="sm" weight="semibold">自分の英語</Text>
        <SegmentedControl label="自分の英語" size="lg" layout="fill" value={s.replyStyle} onChange={(v) => props.onChange({ replyStyle: v as ReplyStyle })} data-testid="conv-reply-style">
          <SegmentedControlItem value="speak" label="アプリに話させる" data-testid="conv-reply-speak" />
          <SegmentedControlItem value="self" label="自分で読む" data-testid="conv-reply-self" />
        </SegmentedControl>
        <Text size="sm" color="secondary" textWrap="pretty">
          {s.replyStyle === 'speak' ? '英語をスピーカーで読み上げます (上の「英語を読み上げ」が ON のとき)。' : '読み上げずに、英語の下にカタカナの読み方を出します (ひとりで操作の画面のみ)。'}
        </Text>
        <div className="switch-row">
          <Switch
            label="相手の言葉を日本語で読み上げ"
            description="イヤホン向け。読み上げ中はマイクが止まるので、相手の続きを聞き逃すことがあります。"
            value={s.readPartnerJa}
            onChange={(on) => props.onChange({ readPartnerJa: on })}
            data-testid="conv-read-ja"
          />
        </div>
      </div>
    </BottomSheet>
  );
}

/** 相手に見せる: the English in very large text, full screen. Back gesture and Escape close it (modal <dialog>). */
function ShowCard({ item, onClose }: { item: Utterance | null; onClose: () => void }) {
  const [rotated, setRotated] = useState(false);
  useEffect(() => setRotated(false), [item]);
  return (
    <Dialog isOpen={!!item} onOpenChange={(o) => !o && onClose()} variant="fullscreen" aria-label="相手に見せる">
      {item && (
        <section className="show-card" data-testid="conv-show-card">
          <div className={`show-text ${rotated ? 'rotated' : ''}`} data-testid="conv-show-text">
            <p className="show-en" lang="en">{item.translated}</p>
            <p className="show-ja">{item.original}</p>
          </div>
          <div className="show-actions">
            <ToggleButton label="180度回転" icon={iconEl('rotate')} isPressed={rotated} onPressedChange={setRotated} data-testid="conv-show-rotate" />
            <Button label="読み上げ" icon={iconEl('volume')} onClick={() => speak(item.translated, 'en-US')} />
            <Button label="閉じる" icon={iconEl('close')} variant="primary" onClick={onClose} data-testid="conv-show-close" />
          </div>
        </section>
      )}
    </Dialog>
  );
}

/**
 * Saves final utterances into the current history session. A session starts with
 * the first final utterance and ends on unmount, after CONV_SILENCE_MS of
 * silence, or when the user starts a new conversation.
 */
function useConvRecorder() {
  const cur = useRef<{ id: string; lastAt: number } | null>(null);
  const [id, setId] = useState<string | null>(null);
  const showToast = useToast();
  const record = (u: Utterance) => {
    const now = Date.now();
    if (cur.current && now - cur.current.lastAt > CONV_SILENCE_MS) void autoTitleSession(cur.current.id);
    if (!cur.current || now - cur.current.lastAt > CONV_SILENCE_MS) cur.current = { id: newId(), lastAt: now };
    cur.current.lastAt = now;
    clearTimeout(timer.current);
    const sid = cur.current.id;
    timer.current = setTimeout(() => void autoTitleSession(sid), CONV_SILENCE_MS + 1000);
    setId(cur.current.id);
    appendConvItem(cur.current.id, { at: now, lang: u.lang, original: u.original, translated: u.translated })
      .then((removed) => removed && showToast({ body: `履歴の上限を超えたため、古い会話 ${removed} 件を削除しました`, isAutoHide: true }))
      .catch((err) => console.warn('history save failed', err));
  };
  // Title generation runs in the background; it is queued behind the last save so the final utterance is included.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (cur.current) void autoTitleSession(cur.current.id);
  }, []);
  const end = () => {
    clearTimeout(timer.current);
    if (cur.current) void autoTitleSession(cur.current.id);
    cur.current = null;
    setId(null);
  };
  return { id, record, end };
}

function Half(props: {
  lang: Lang;
  items: Utterance[];
  mode: ListenMode | null;
  state: ListenState;
  level: number;
  onMic: () => void;
  flipped?: boolean;
  children?: React.ReactNode;
}) {
  const { lang, items } = props;
  const txt = TEXT[lang];
  const listRef = useRef<HTMLDivElement>(null);
  const active = props.mode === lang || props.mode === 'auto';
  const mine = props.mode === lang;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [items]);

  return (
    <section className={`half ${props.flipped ? 'flipped' : ''} ${active ? 'active' : ''}`} data-testid={`half-${lang}`}>
      <div className="bubbles" ref={listRef}>
        {items.length === 0 && (
          <div className="empty-note"><Text color="secondary" textWrap="pretty">{txt.empty}</Text></div>
        )}
        {items.map((u) => {
          const own = u.lang === lang;
          // A failed final never shows a translation (an earlier partial one would look complete).
          const tr = u.failed ? txt.failed : u.translated;
          const main = own ? u.original : tr || '…';
          const sub = own ? tr : u.original;
          return (
            <div key={u.id} className={`bubble ${own ? 'own' : 'theirs'} ${u.partial ? 'partial' : ''}`}>
              <div className="main">{main}</div>
              {sub && <div className="sub">{sub}</div>}
              {!u.partial && !own && !u.failed && (
                <span className="replay">
                  <IconButton label="もう一度再生" icon={iconEl('volume')} size="sm" onClick={() => speak(main, lang)} />
                </span>
              )}
            </div>
          );
        })}
      </div>
      {props.children}
      <button
        className={`mic ${mine ? 'live' : ''}`}
        style={{ ['--level' as string]: mine ? props.level : 0 }}
        onClick={props.onMic}
        data-testid={`conv-mic-${lang}`}
        aria-pressed={mine}
      >
        <span className="mic-ring" />
        <span className="mic-icon">
          {mine && props.state === 'connecting' ? <Spinner size="md" shade="inherit" /> : <AppIcon name={mine ? 'stop' : 'mic'} size={24} />}
        </span>
        <span className="mic-label">{mine ? txt.listening : txt.tap}</span>
      </button>
    </section>
  );
}

function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const send = (s: string) => {
    if (!s.trim()) return;
    onSend(s.trim());
    setText('');
  };
  return (
    <div className="composer">
      {open && (
        <div className="phrases">
          {PHRASES.map((p) => (
            <Button key={p} label={p} size="sm" onClick={() => send(p)} />
          ))}
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <ToggleButton label="定型文" icon={iconEl('chat')} isIconOnly isPressed={open} onPressedChange={setOpen} data-testid="conv-phrases" />
        <TextInput
          label="日本語で入力"
          isLabelHidden
          width="100%"
          value={text}
          onChange={setText}
          placeholder="日本語で入力 → 英語で表示・読み上げ"
          enterKeyHint="send"
          data-testid="conv-input"
        />
        <IconButton label="送信" icon={iconEl('send')} variant="primary" type="submit" isDisabled={!text.trim()} data-testid="conv-send" />
      </form>
    </div>
  );
}
