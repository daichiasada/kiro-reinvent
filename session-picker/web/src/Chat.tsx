import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { CHAT_LIMITS, type MemoryTurn } from './core';
import { AppIcon, iconEl } from './ui/icons';

export const GREETING = 'こんにちは。re:Invent で知りたいことを一緒に整理します。まず、気になる分野やサービスを教えてください。';
export const GREETING_CHIPS = ['生成 AI を学びたい', 'セキュリティを深めたい', 'コストを下げたい', 'まだ決まっていない'];

export interface Condition {
  id: string;
  label: string;
}

export interface ChatProps {
  turns: MemoryTurn[];
  summary: string;
  turnCount: number;
  pending: boolean;
  error: string | null;
  quickReplies: string[];
  ready: boolean;
  fallback: boolean;
  /** The session is in ERGO mode: the label is shown and each turn may take longer. */
  ergo: boolean;
  /** Server notice when an ERGO chat turn was answered by the default model. */
  ergoNotice: string | null;
  recommending: boolean;
  hasResult: boolean;
  conditions: Condition[];
  /** Narrow screens: the panel is a modal drawer from the right. */
  drawer: boolean;
  /** Not shown (closed drawer or collapsed panel). */
  hidden: boolean;
  inputRef: Ref<HTMLTextAreaElement>;
  /** Resolves true when the message was answered (false: keep the text so the user can retry). */
  onSend: (text: string) => Promise<boolean>;
  /** Resend the last user message after dropping the last exchange. Resolves with the text when it failed. */
  onRegenerate: () => Promise<string | null>;
  onStop: () => void;
  onRecommend: () => void;
  onReset: () => void;
  onClearCondition: (id: string) => void;
  onClose: () => void;
  onWidth: (px: number) => void;
}

/** Assistant text as blocks: fenced code, bullet or numbered lists, paragraphs. Everything is rendered as React text (no HTML). */
function Body({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const lines = text.split('\n');
  const item = /^\s*(?:[-*・]|\d+[.)])\s+(.*)$/;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (l.trimStart().startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) code.push(lines[i++]);
      i++;
      out.push(<pre className="code" key={out.length}><code>{code.join('\n')}</code></pre>);
    } else if (item.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[] = [];
      while (i < lines.length && item.test(lines[i])) items.push(item.exec(lines[i++])![1]);
      const li = items.map((t, k) => <li key={k}>{t}</li>);
      out.push(ordered ? <ol className="list" key={out.length}>{li}</ol> : <ul className="list" key={out.length}>{li}</ul>);
    } else if (!l.trim()) i++;
    else {
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !item.test(lines[i]) && !lines[i].trimStart().startsWith('```')) para.push(lines[i++]);
      out.push(<p className="para" key={out.length}>{para.join('\n')}</p>);
    }
  }
  return <Fragment>{out}</Fragment>;
}

const FEEDBACK_NOTE = 'この端末の画面内にだけ記録します。保存や集計はしません';

function Handle({ onWidth }: { onWidth: (px: number) => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const width = () => ref.current?.parentElement?.getBoundingClientRect().width ?? 0;
  const [now, setNow] = useState(0);
  useEffect(() => setNow(Math.round(width())), []);
  const set = (px: number) => {
    const v = Math.round(Math.min(Math.max(px, 380), Math.min(640, window.innerWidth * 0.5)));
    onWidth(v);
    setNow(v);
  };
  return (
    <span
      ref={ref}
      className="chat-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="チャット欄の幅 (左右の矢印キーで変更)"
      aria-valuemin={380}
      aria-valuemax={640}
      aria-valuenow={now}
      tabIndex={0}
      data-testid="chat-resize"
      onPointerDown={(e: PointerEvent<HTMLSpanElement>) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e: PointerEvent<HTMLSpanElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) set(window.innerWidth - e.clientX);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); set(width() + 24); }
        if (e.key === 'ArrowRight') { e.preventDefault(); set(width() - 24); }
      }}
    />
  );
}

export function Chat(p: ChatProps) {
  const [text, setText] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [inflight, setInflight] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [memOpen, setMemOpen] = useState(true);
  const [away, setAway] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [vote, setVote] = useState<Record<string, 'up' | 'down'>>({});
  const composing = useRef(false);
  const sent = useRef<string | null>(null);
  const stick = useRef(true);
  const logRef = useRef<HTMLOListElement>(null);
  const panel = useRef<HTMLElement>(null);
  const limit = p.turnCount >= CHAT_LIMITS.maxTurnCount;
  const chips = p.turns.length === 0 ? GREETING_CHIPS : p.quickReplies;
  const last = p.turns.length >= 2 && p.turns[p.turns.length - 1].role === 'assistant' && p.turns[p.turns.length - 2].role === 'user';

  const send = (t: string) => {
    const v = t.trim();
    if (!v || p.pending || limit) return;
    setText('');
    setFailed(null);
    setInflight(v);
    sent.current = v;
    stick.current = true;
    void p.onSend(v).then((ok) => {
      setInflight(null);
      sent.current = null;
      if (!ok) {
        setFailed(v);
        setText((cur) => cur || v);
      }
    });
  };
  const stop = () => {
    const v = sent.current;
    p.onStop();
    if (v) setText((cur) => cur || v);
  };
  const regenerate = () => {
    stick.current = true;
    void p.onRegenerate().then((t) => {
      if (t) {
        setFailed(t);
        setText((cur) => cur || t);
      }
    });
  };

  const onScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near;
    setAway(!near);
  };
  const toBottom = () => {
    const el = logRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight });
    stick.current = true;
    setAway(false);
  };
  // Follow new messages only while the reader is near the bottom (or just sent something).
  useLayoutEffect(() => {
    if (stick.current && !p.hidden) toBottom();
  }, [p.turns.length, p.pending, p.recommending, p.error, inflight, p.hidden, p.conditions.length, memOpen]);

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || (e.target as HTMLElement).tagName !== 'TEXTAREA') return;
    // IME: the Enter that confirms a conversion must not send. Chrome sets isComposing, Safari fires compositionend first and reports keyCode 229.
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send(text);
  };

  // Closing the confirm removes the focused button; put focus back on the button that opened it.
  const cancelConfirm = () => {
    setConfirm(false);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[data-testid="chat-new"]')?.focus());
  };
  const onPanelKey = (e: KeyboardEvent<HTMLElement>) => {
    if (!p.drawer) return;
    if (e.key === 'Escape') {
      if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (confirm) cancelConfirm();
      else p.onClose();
    } else if (e.key === 'Tab' && panel.current) {
      const f = [...panel.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"], input:not([disabled])')].filter((x) => x.offsetParent !== null && !x.closest('[inert]'));
      if (!f.length) return;
      const first = f[0], end = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); end.focus(); }
      else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first.focus(); }
    }
  };

  const copy = (i: number, t: string) => {
    navigator.clipboard.writeText(t).then(() => {
      setCopied(i);
      setTimeout(() => setCopied((c) => (c === i ? null : c)), 2000);
    }, () => undefined);
  };
  const rate = (key: string, v: 'up' | 'down') =>
    setVote((cur) => {
      const n = { ...cur };
      if (n[key] === v) delete n[key];
      else n[key] = v;
      return n;
    });
  const stage = p.recommending ? '候補を検索中' : '条件を整理中';

  return (
    <aside
      ref={panel}
      id="chat-panel"
      className="chat-panel"
      /* allow-panel: the chat column is its own grid column, see styles.css */
      aria-label="チャットで条件を決める"
      role={p.drawer ? 'dialog' : 'complementary'}
      aria-modal={p.drawer ? true : undefined}
      hidden={p.hidden}
      onKeyDown={onPanelKey}
      data-testid="chat"
    >
      {p.drawer ? null : <Handle onWidth={p.onWidth} />}
      <header className="chat-head" inert={confirm}>
        <Heading level={2}>チャットで条件を決める</Heading>
        <Stack direction="horizontal" gap={1} align="center">
          {p.ergo ? <Badge label="ERGO" variant="teal" data-testid="chat-ergo-label" /> : null}
          <Text type="supporting" data-testid="chat-count">
            発言 {p.turnCount} / {CHAT_LIMITS.maxTurnCount}
          </Text>
          <Button label="新しい相談" icon={iconEl('reset')} variant="ghost" size="sm" onClick={() => setConfirm(true)} data-testid="chat-new" />
          <Button label="チャットを閉じる" icon={iconEl(p.drawer ? 'x' : 'panelClose')} isIconOnly variant="ghost" size="sm" onClick={p.onClose} data-testid="chat-close" />
        </Stack>
      </header>

      <details className="privacy" inert={confirm} data-testid="privacy">
        <summary>入力内容の扱い (AWS Bedrock へ送信、サーバーには保存しません)</summary>
        <p className="para">
          チャットとフォームに入力した内容は、おすすめや返信を作るために AWS Bedrock (米国 us-west-2) へ送られます。サーバーには保存しません。会話はこのタブの中 (sessionStorage) にだけ残り、タブを閉じると消えます。結果は入力のハッシュ値だけをキーに 7 日間保存され、共有リンクにも入力は含まれません。名前や連絡先は入力しないでください。
        </p>
      </details>

      {p.conditions.length || p.summary ? (
        <section className="mem" inert={confirm} aria-label="覚えている条件">
          <Button
            label={`覚えている条件 (${p.conditions.length})`}
            icon={iconEl('chevron')}
            variant="ghost"
            size="sm"
            aria-expanded={memOpen}
            onClick={() => setMemOpen((o) => !o)}
            data-testid="mem-toggle"
          />
          {memOpen ? (
            <section className="mem-body" data-allow-scroll tabIndex={0} role="group" aria-label="覚えている条件の一覧。選ぶとその条件を外します">
              <Stack direction="horizontal" gap={1} wrap="wrap">
                {p.conditions.map((c) => (
                  <Button key={c.id} label={c.label} tooltip="この条件を外す (フォームにも反映)" icon={iconEl('x')} variant="secondary" size="sm" onClick={() => p.onClearCondition(c.id)} data-testid={`cond-${c.id}`} />
                ))}
              </Stack>
              {p.summary ? (
                <Text type="supporting" data-testid="chat-summary">
                  これまでの要約: {p.summary}
                </Text>
              ) : null}
            </section>
          ) : p.summary ? (
            <span hidden data-testid="chat-summary">これまでの要約: {p.summary}</span>
          ) : null}
        </section>
      ) : null}

      <section className="log-wrap" aria-label="会話" inert={confirm}>
        <ol className="msgs" role="log" aria-live="polite" aria-label="会話" ref={logRef} onScroll={onScroll} tabIndex={0} inert={confirm} data-allow-scroll data-testid="chat-log">
          {p.turns.length === 0 && inflight === null ? (
            <li className="msg assistant" data-testid="msg-greeting">
              <span className="who"><AppIcon name="bot" />アシスタント</span>
              <p className="para">{GREETING}</p>
            </li>
          ) : null}
          {p.turns.map((t, i) => (
            <li className={`msg ${t.role}`} key={i} data-testid={`msg-${t.role}`}>
              <span className="who"><AppIcon name={t.role === 'user' ? 'user' : 'bot'} />{t.role === 'user' ? 'あなた' : 'アシスタント'}</span>
              {t.role === 'assistant' ? <Body text={t.text} /> : <p className="para">{t.text}</p>}
              {t.role === 'assistant' ? (
                <span className="actions" role="group" aria-label="この返信の操作">
                  <Button label={copied === i ? 'コピーしました' : 'コピー'} tooltip={copied === i ? 'コピーしました' : '返信をコピー'} icon={iconEl(copied === i ? 'check' : 'copy')} isIconOnly variant="ghost" size="sm" onClick={() => copy(i, t.text)} data-testid="msg-copy" />
                  <Button label="役に立った" tooltip={`役に立った。${FEEDBACK_NOTE}`} icon={iconEl('thumbUp')} isIconOnly variant="ghost" size="sm" aria-pressed={vote[t.text] === 'up'} onClick={() => rate(t.text, 'up')} data-testid="msg-up" />
                  <Button label="役に立たなかった" tooltip={`役に立たなかった。${FEEDBACK_NOTE}`} icon={iconEl('thumbDown')} isIconOnly variant="ghost" size="sm" aria-pressed={vote[t.text] === 'down'} onClick={() => rate(t.text, 'down')} data-testid="msg-down" />
                  {last && i === p.turns.length - 1 ? (
                    <Button label="やり直す" tooltip="直前の質問でもう一度答えてもらう" icon={iconEl('refresh')} variant="ghost" size="sm" isDisabled={p.pending || p.recommending} onClick={regenerate} data-testid="msg-regenerate" />
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
          {inflight !== null ? (
            <li className="msg user" data-testid="msg-user-pending">
              <span className="who"><AppIcon name="user" />あなた</span>
              <p className="para">{inflight}</p>
            </li>
          ) : null}
          {p.pending || p.recommending ? (
            <li className="msg assistant stage" data-testid="chat-pending">
              <Spinner size="sm" label="考えています" />
              <Text type="supporting" data-testid="chat-stage">{stage}</Text>
              {p.ergo && p.pending ? <Text type="supporting" data-testid="chat-ergo-wait">ERGOで考え中… 20秒〜1分ほどかかることがあります。「停止」で取り消せます</Text> : null}
            </li>
          ) : null}
        {p.error ? (
          <li className="msg note">
          <Banner status="warning" collapsible={false} title="返信できませんでした" description={p.error} data-testid="chat-error">
            {failed ? <Button label="再試行" icon={iconEl('refresh')} variant="secondary" size="sm" onClick={() => send(failed)} data-testid="chat-retry" /> : null}
          </Banner>
          </li>
        ) : null}
        {p.ergoNotice && !p.error && !p.pending ? <li className="msg note"><Text type="supporting" data-testid="chat-ergo-notice">{p.ergoNotice}</Text></li> : null}
        {p.fallback && !p.error ? <li className="msg note"><Text type="supporting" data-testid="chat-fallback">簡易モードで答えています (AI を使えませんでした)。フォームの条件でおすすめは作れます。</Text></li> : null}
        {limit ? (
          <li className="msg note">
          <Banner status="info" collapsible={false} title="この相談の発言上限に達しました" description="今の条件でおすすめを出すか、「新しい相談」で最初からやり直してください。" data-testid="chat-limit" />
          </li>
        ) : null}

        </ol>
        {away ? (
          <span className="to-bottom">
            <Button label="最新のメッセージへ" tooltip="最新のメッセージへ" icon={iconEl('down')} isIconOnly variant="secondary" size="sm" onClick={toBottom} data-testid="chat-bottom" />
          </span>
        ) : null}
      </section>

      {confirm ? (
          <span className="confirm-pop">
          <Banner status="warning" collapsible={false} title="会話と条件を消しますか" description="この相談の会話、要約、フォームの条件がこのブラウザから消えます。保存した HTML は消えません。" data-testid="chat-confirm">
            <Stack direction="horizontal" gap={2}>
              <Button
                label="消して始める"
                variant="primary"
                size="sm"
                onClick={() => {
                  setConfirm(false);
                  setText('');
                  setFailed(null);
                  p.onReset();
                }}
                data-testid="chat-new-ok"
              />
              <Button label="やめる" variant="secondary" size="sm" onClick={cancelConfirm} data-testid="chat-new-cancel" />
            </Stack>
          </Banner>
        </span>
      ) : null}
      <section className="composer-area" inert={confirm} aria-label="メッセージの入力">
        {chips.length && !limit ? (
          <Stack direction="horizontal" gap={1} wrap="wrap" role="group" aria-label="返信の候補" data-testid="quick-replies">
            {chips.map((c) => (
              <Button key={c} label={c} size="sm" variant="secondary" isDisabled={p.pending} onClick={() => send(c)} />
            ))}
          </Stack>
        ) : null}

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
          onKeyDown={onKeyDown}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
        >
          <TextArea
            ref={p.inputRef}
            label={p.hasResult ? '結果への要望 (例: もっとハンズオン寄りに)' : 'メッセージ'}
            isLabelHidden
            placeholder={p.hasResult ? '結果への要望 (例: もっとハンズオン寄りに)' : 'メッセージを入力 (Enter で送信、Shift+Enter で改行)'}
            rows={2}
            containerClassName="grow"
            controlStyle={{ height: 'auto' }}
            value={text}
            onChange={(v) => setText([...v].slice(0, CHAT_LIMITS.message).join(''))}
            isDisabled={limit}
            enterKeyHint="send"
            data-allow-scroll
            data-testid="chat-input"
          />
          <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
            <Text type="supporting">
              {[...text].length} / {CHAT_LIMITS.message} 文字
            </Text>
            <Stack direction="horizontal" gap={2} align="center">
              <Button label="おすすめを出して" icon={iconEl('sparkles')} variant={p.ready ? 'primary' : 'secondary'} size="sm" isLoading={p.recommending} isDisabled={p.recommending} onClick={p.onRecommend} data-testid="chat-recommend" />
              {p.pending ? (
                <Button key="stop" type="button" variant="secondary" size="sm" label="停止" icon={iconEl('stop')} onClick={stop} data-testid="chat-stop" />
              ) : (
                <Button key="send" type="submit" variant="primary" size="sm" label="送信" icon={iconEl('send')} isDisabled={!text.trim() || limit} data-testid="chat-send" />
              )}
            </Stack>
          </Stack>
        </form>
      </section>
    </aside>
  );
}
