import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { getConfig } from '../config';
import { errorMessage } from '../lib/aws';
import { newId } from '../lib/db';
import { deleteAskThread, saveAskThread, type AskThread } from '../lib/history';
import { ask, MEMORY_TURNS, ORIGIN_LABEL, safeSourceUrl, type Origin, type Source, type Step } from '../lib/rag';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { AppIcon, iconEl } from '../ui/icons';
import './talk.css';

// The history sheet loads on first open, keeping it out of the 質問 bundle.
const AskHistory = lazy(() => import('./AskHistory').then((m) => ({ default: m.AskHistory })));

interface Turn {
  at: number;
  q: string;
  /** Streamed draft while loading, then the verified answer. */
  a: string;
  query?: string;
  sources: Source[];
  loading: boolean;
  step?: Step;
  removed?: number;
  grounded?: boolean;
  failed?: Origin[];
  error?: string;
}

const SAMPLES = ['Amazon Bedrock とは?', 'Lambda 関数の最大実行時間は?', 'S3 の整合性モデルは?', 'Amazon Q でできることは?'];
const STEP_LABEL: Record<Step, string> = {
  rewrite: '質問を整理中…',
  search: 'AWS ドキュメントを検索中…',
  answer: '回答を作成中… (出典のない文はあとで除きます)',
  verify: '出典を確認中…',
};

/** Renders [n] markers as links to the matching source. */
function withCitations(text: string, sources: Source[]): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[(\d+)\]/g)) {
    const s = sources.find((x) => x.n === Number(m[1]));
    if (!s) continue;
    out.push(text.slice(last, m.index));
    out.push(
      <Link key={`${m.index}`} href={s.url} target="_blank" rel="noopener noreferrer" label={`出典 ${s.n}: ${s.title}`} size="sm" weight="semibold">
        {`[${s.n}]`}
      </Link>,
    );
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function toTurns(t: AskThread): Turn[] {
  return t.turns.map((x) => {
    const sources = (x.sources ?? [])
      .filter((s) => safeSourceUrl(s.url, s.origin))
      .map((s, i) => ({ n: s.n ?? i + 1, url: s.url, title: s.title ?? s.url, origin: s.origin ?? 'docs' }));
    // Threads saved before `removed` existed have no count: the badge then only states that every shown sentence is cited.
    return {
      at: x.at, q: x.question, a: x.answer, query: x.query, sources, loading: false,
      grounded: (x.grounded ?? true) && sources.length > 0, removed: x.removed, failed: x.failed,
    };
  });
}

export function AskView() {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [thread, setThread] = useState<{ id: string; createdAt: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyUsed, setHistoryUsed] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(false);
  const showToast = useToast();
  const busy = turns.some((t) => t.loading);
  const crawledAt = getConfig().knowledgeBaseCrawledAt;

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [turns]);
  // Auto-save after every finished turn.
  useEffect(() => {
    if (!dirtyRef.current || !thread || busy) return;
    dirtyRef.current = false;
    void persist(thread.id, thread.createdAt, turns);
  });

  const update = (i: number, patch: Partial<Turn> | ((t: Turn) => Partial<Turn>)) =>
    setTurns((all) => all.map((t, j) => (j === i ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t)));

  /** Saves the finished turns of the current thread on this device. */
  async function persist(id: string, createdAt: number, all: Turn[]) {
    const done = all.filter((t) => !t.loading && !t.error);
    if (!done.length) return;
    try {
      await saveAskThread({
        id,
        title: done[0].q.slice(0, 80),
        createdAt,
        updatedAt: Date.now(),
        turns: done.map((t) => ({
          at: t.at,
          question: t.q,
          answer: t.a,
          query: t.query,
          sources: t.sources.map(({ n, url, title, origin }) => ({ n, url, title, origin })),
          removed: t.removed ?? 0,
          grounded: !!t.grounded,
          failed: t.failed?.length ? t.failed : undefined,
        })),
      });
    } catch (err) {
      showToast({ body: `履歴を保存できませんでした: ${errorMessage(err)}`, type: 'error', isAutoHide: true });
    }
  }

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput('');
    const cur = thread ?? { id: newId(), createdAt: Date.now() };
    if (!thread) setThread(cur);
    // Memory: the last turns with their verified answers, without the old [n] markers (they point at that turn's
    // sources; the server strips them too).
    const memory = turns
      .filter((t) => !t.loading && !t.error)
      .slice(-MEMORY_TURNS)
      .map((t) => ({ q: t.q, a: t.a.replace(/\s*\[\d+\]/g, '') }));
    const i = turns.length;
    setTurns((all) => [...all, { at: Date.now(), q, a: '', sources: [], loading: true }]);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const got: { final?: Partial<Turn> } = {};
      await ask(
        q,
        memory,
        (e) => {
          if (e.type === 'status') update(i, { step: e.step });
          else if (e.type === 'rewrite') update(i, { query: e.query });
          else if (e.type === 'sources') update(i, { failed: e.failed });
          else if (e.type === 'delta') update(i, (t) => ({ a: t.a + e.text }));
          else if (e.type === 'final') {
            got.final = { a: e.answer, sources: e.sources.filter((s) => safeSourceUrl(s.url, s.origin)), removed: e.removed, grounded: e.grounded };
          }
        },
        ac.signal,
      );
      if (!got.final) throw new Error('回答が途中で終わりました。もう一度お試しください。');
      dirtyRef.current = true;
      update(i, { ...got.final, loading: false, step: undefined });
    } catch (err) {
      if (!ac.signal.aborted) update(i, { loading: false, step: undefined, a: '', error: errorMessage(err) });
    }
  }

  function startNew() {
    abortRef.current?.abort();
    dirtyRef.current = false;
    setTurns([]);
    setThread(null);
    setInput('');
  }

  function resume(t: AskThread) {
    abortRef.current?.abort();
    dirtyRef.current = false;
    setThread({ id: t.id, createdAt: t.createdAt });
    setTurns(toTurns(t));
  }

  async function removeThread() {
    setConfirmDelete(false);
    if (thread) await deleteAskThread(thread.id);
    startNew();
    showToast({ body: '質問の履歴を削除しました', isAutoHide: true });
  }

  return (
    <div className="ask">
      <div className="ask-bar">
        {turns.length > 0 && (
          <Button label="新しい質問" icon={iconEl('plus')} onClick={startNew} data-testid="ask-new" />
        )}
        {thread && !busy && turns.length > 0 && (
          <IconButton label="この質問の履歴を削除" icon={iconEl('trash')} onClick={() => setConfirmDelete(true)} data-testid="ask-delete" />
        )}
        <IconButton label="質問の履歴" icon={iconEl('history')} onClick={() => { setHistoryUsed(true); setHistoryOpen(true); }} data-testid="ask-history-open" />
      </div>
      <div className="ask-scroll">
        {!turns.length && (
          <div className="ask-intro">
            <Text as="p" color="secondary" textWrap="pretty">
              最新の AWS ドキュメント (docs.aws.amazon.com などを AWS Knowledge MCP Server で検索) と、AWS 日本語サイト (aws.amazon.com/jp) から取り込んだ情報だけを根拠に、日本語で答えます。前の質問を覚えているので「それの料金は?」のように続けて聞けます。
            </Text>
            <div className="ask-samples">
              {SAMPLES.map((s) => (
                <Button label={s} key={s} icon={iconEl('search')} onClick={() => send(s)} isDisabled={busy} data-testid="ask-sample" />
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) => (
          <div key={`${t.at}-${i}`} className="ask-turn">
            <p className="ask-q"><Text as="span" type="inherit">{t.q}</Text></p>
            {t.query && t.query !== t.q && (
              <Text as="p" size="xsm" color="secondary" textWrap="pretty" className="ask-query" data-testid="ask-query">{`検索: ${t.query}`}</Text>
            )}
            <Card padding={4}>
              <div className="ask-a" aria-busy={t.loading}>
                {t.loading && (
                  <div className="with-icon" role="status">
                    <Spinner size="sm" />
                    <Text color="secondary">{t.step ? STEP_LABEL[t.step] : '検索して回答を作成中…'}</Text>
                  </div>
                )}
                {t.loading && t.a && (
                  // Draft: shown while streaming, replaced by the verified answer.
                  <Text as="p" color="secondary" className="ask-text ask-draft" textWrap="pretty">{t.a}</Text>
                )}
                {!t.loading && t.a && <Text as="p" className="ask-text" textWrap="pretty">{withCitations(t.a, t.sources)}</Text>}
                {!t.loading && !t.error && t.grounded && (
                  <span className="with-icon" data-testid="ask-verified">
                    <AppIcon name={t.removed ? 'info' : 'check'} size={16} color="secondary" />
                    <Text size="sm" color="secondary">{t.removed ? `出典つきの文だけを表示 (出典のない文を ${t.removed} 件除きました)` : '出典つきの文だけを表示'}</Text>
                  </span>
                )}
                {!t.loading && !t.error && !!t.failed?.length && (
                  <Text as="p" size="sm" color="secondary" textWrap="pretty" data-testid="ask-partial">
                    {`${t.failed.map((o) => ORIGIN_LABEL[o]).join('・')}を検索できなかったため、残りの情報だけで答えました。`}
                  </Text>
                )}
                {t.error && <Banner status="error" title="回答を取得できませんでした" description={t.error} collapsible={false} />}
                {!t.loading && t.sources.length > 0 && (
                  <List density="compact" hasDividers={false} aria-label="出典">
                    {t.sources.map((s) => (
                      <ListItem
                        key={s.n}
                        label={`[${s.n}] ${s.title}`}
                        description={`${ORIGIN_LABEL[s.origin]} ・ ${s.url.replace('https://', '')}`}
                        startContent={<AppIcon name="external" size={16} />}
                        href={s.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    ))}
                  </List>
                )}
              </div>
            </Card>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <Text as="p" size="xsm" color="secondary" textWrap="pretty" className="ask-note">
        回答は AWS ドキュメント (質問のたびに検索)、aws.amazon.com/jp を {crawledAt} に取り込んだ内容、re:Invent 2026 の会場情報 (出典の取得日つき) に基づきます。出典のない文は表示しませんが、文の内容が出典と合っているかまでは自動で確かめていません。出典で確認してください。
      </Text>
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        <TextInput
          label="質問"
          isLabelHidden
          width="100%"
          value={input}
          onChange={(v) => setInput(v)}
          placeholder={turns.length ? '続けて質問 (前の質問を覚えています)' : 'AWS について質問'}
          enterKeyHint="send"
          data-testid="ask-input"
        />
        <IconButton label={busy ? '回答中' : '送信'} icon={busy ? <Spinner size="sm" shade="inherit" /> : iconEl('send')} variant="primary" type="submit" isDisabled={busy || !input.trim()} data-testid="ask-send" />
      </form>
      {historyUsed && (
        <Suspense fallback={null}>
          <AskHistory isOpen={historyOpen} onOpenChange={setHistoryOpen} onResume={resume} onNew={startNew} />
        </Suspense>
      )}
      <AlertDialog
        isOpen={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="この質問の履歴を削除しますか?"
        description="このスマホから、この質問と回答をすべて削除します。"
        actionLabel="削除"
        cancelLabel="キャンセル"
        onAction={removeThread}
      />
    </div>
  );
}
