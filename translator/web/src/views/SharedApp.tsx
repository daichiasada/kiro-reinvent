import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, loadShared, makeApi, makePhotoResolver, parseSharedHash, type SharedApi, type SharedTimeline } from '../lib/shareSync/readonlySource';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { TimelineView } from './TimelineView';
import '../share/share.css';

/** 共有リンク (#/shared/<id>) の入口。パスコードだけで入り、普段のタイムライン画面を閲覧専用で表示する。
 * Cognito、IndexedDB、タブ、サインアウトは持たない。main.tsx が setReadOnlyMode() を呼んでから、この画面を読み込む。 */
type Gate = { gate: true; message: string; wrong: boolean; locked: boolean };
type State = 'loading' | 'no-id' | Gate | Error | SharedTimeline;

const isGate = (s: State): s is Gate => typeof s === 'object' && !(s instanceof Error) && 'gate' in s;
const when = (ms: number) => new Date(ms).toLocaleString('ja-JP', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });

function PasscodeGate({ gate, onSubmit, busy }: { gate: Gate; onSubmit: (code: string) => void; busy: boolean }) {
  const [code, setCode] = useState('');
  return (
    <div className="share-center">
      <form className="share-gate" onSubmit={(e) => { e.preventDefault(); if (code) onSubmit(code); }} data-testid="shared-gate">
        <Heading level={2}>パスコードが必要です</Heading>
        <Text color="secondary" textWrap="pretty">この共有を作成した人から伝えられたパスコードを入力してください。</Text>
        <TextInput label="パスコード" type="password" value={code} onChange={setCode} width="100%" autoComplete="off" isDisabled={gate.locked} data-testid="shared-pass-input" />
        {(gate.wrong || gate.locked) && <Banner status="error" title={gate.message} collapsible={false} data-testid="shared-pass-error" />}
        <Button label={busy ? '確認中…' : '開く'} type="submit" variant="primary" isLoading={busy} isDisabled={!code || gate.locked} data-testid="shared-pass-submit" />
      </form>
    </div>
  );
}

const failure = (e: unknown): Error => {
  if (e instanceof ApiError && e.code === 'stale') return new Error('共有が更新されました。ページを開き直してください。');
  return e instanceof Error ? e : new Error('読み込めませんでした');
};

export default function SharedApp() {
  const [state, setState] = useState<State>('loading');
  const [busy, setBusy] = useState(false);
  const api = useRef<SharedApi | null>(null);
  const resolver = useRef<ReturnType<typeof makePhotoResolver> | null>(null);
  const syncId = useRef('');

  const open = useCallback((code?: string) => {
    const id = parseSharedHash(location.hash);
    if (!id) return setState('no-id');
    if (!api.current) {
      api.current = makeApi(id);
      resolver.current = makePhotoResolver(api.current, () => syncId.current);
    }
    const a = api.current;
    setBusy(code !== undefined);
    a.manifest(code)
      .then((first) => loadShared(a, first))
      .then((d) => { syncId.current = d.syncId; setState({ ...d, resolver: resolver.current! }); })
      .catch((e: unknown) => {
        if (e instanceof ApiError && (e.code === 'passcode' || e.code === 'locked')) setState({ gate: true, message: e.message, wrong: !!e.info.wrong, locked: e.code === 'locked' });
        else setState(failure(e));
      })
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => { open(); return () => resolver.current?.dispose(); }, [open]);

  if (state === 'loading') return <div className="share-center"><Spinner size="lg" label="読み込み中" /></div>;
  if (state === 'no-id') return <div className="share-center"><Banner status="error" title="共有リンクが正しくありません" description="送られたリンクをそのまま開いてください。" collapsible={false} /></div>;
  if (state instanceof Error) return <div className="share-center"><Banner status="error" title="開けませんでした" description={state.message} collapsible={false} data-testid="shared-error" /></div>;
  if (isGate(state)) return <PasscodeGate gate={state} onSubmit={(c) => open(c)} busy={busy} />;

  const dropped = state.dropped;
  return (
    <div className="app" data-testid="shared-app">
      <Banner status="info" title="ReadOnlyの共有です" description={`最終同期: ${when(state.syncedAt)} (ラスベガス時間)。作成者が同期するまで更新されません。ここでは何も変更できません。`} collapsible={false} data-testid="shared-banner" />
      {(dropped.days > 0 || dropped.items > 0) && <Text size="sm" color="secondary" data-testid="shared-dropped">{`大きすぎるため、一部 (${dropped.days} 日、${dropped.items} 件) は共有に含まれていません。`}</Text>}
      <main className="view">
        <ErrorBoundary>
          <TimelineView shared={state} />
        </ErrorBoundary>
      </main>
    </div>
  );
}
