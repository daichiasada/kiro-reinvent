import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { passcodeError } from '../lib/shareRef';
import { isShareSyncConfigured, publishShareSync, shareSyncStatus, type ShareSyncStatus } from '../lib/shareSync/publishAws';
import { createSyncShare, isShareSyncTableConfigured, listSyncShares, revokeSyncShare, syncShareViewerUrl, type SyncShareRecord } from '../lib/shareSync/shares';
import { SyncAiAccess } from './SyncAiAccess';
import { AppIcon } from './TimelineParts';

const DAY_MS = 86_400_000;
const when = (t?: number | null) => (t ? new Date(t).toLocaleString('ja-JP') : 'まだありません');
const STATE_LABEL: Record<SyncShareRecord['state'], string> = { active: '有効', expired: '期限切れ', revoked: '取り消し済み' };

/**
 * 同期するReadOnly共有(新): a share is the right to read the data of the last cloud sync, read-only. No category choice, no
 * snapshot: hidden items and the trash are left out of what a sync publishes (see SHARE_SYNC_DESIGN.md). The passcode is mandatory.
 */
export function TimelineSyncShare({ isOpen, prefillTitle, onPrefillUsed }: { isOpen: boolean; prefillTitle?: string | null; onPrefillUsed?: () => void }) {
  const [shares, setShares] = useState<SyncShareRecord[] | null>(null);
  const [status, setStatus] = useState<ShareSyncStatus | null>(shareSyncStatus);
  const [title, setTitle] = useState('');
  const [passcode, setPasscode] = useState('');
  const [expiry, setExpiry] = useState<'none' | '7' | '30'>('30');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<SyncShareRecord | null>(null);
  const showToast = useToast();
  const configured = isShareSyncConfigured() && isShareSyncTableConfigured();

  // 「新しい共有として発行し直す」 on a legacy share: only the title is carried over (no data copy, the passcode is chosen again).
  useEffect(() => {
    if (prefillTitle === null || prefillTitle === undefined) return;
    setTitle(prefillTitle);
    setPasscode('');
    onPrefillUsed?.();
  }, [prefillTitle, onPrefillUsed]);
  const refresh = useCallback(() => {
    if (!configured) return;
    listSyncShares().then(setShares, (e) => { setShares([]); setErr(errorMessage(e)); });
  }, [configured]);
  useEffect(() => { if (isOpen) refresh(); }, [isOpen, refresh]);

  if (!configured) return null;
  const passErr = passcode ? passcodeError(passcode) : null;
  const canCreate = !!title.trim() && !!passcode && !passErr && !busy;

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const rec = await createSyncShare({ title, passcode, expiresAt: expiry === 'none' ? undefined : Date.now() + Number(expiry) * DAY_MS });
      setTitle('');
      setPasscode('');
      // The first projection is published now, so the link works without waiting for the next backup.
      const st = await publishShareSync({ force: true });
      setStatus(st ?? shareSyncStatus());
      showToast({ body: st?.ok ? `共有を作成しました: ${rec.title}` : '共有を作成しましたが、内容の同期はまだです。クラウドバックアップを実行してください', isAutoHide: true });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const syncNow = async () => {
    setBusy(true);
    try { setStatus(await publishShareSync({ force: true })); } finally { setBusy(false); }
  };
  const copy = async (rec: SyncShareRecord) => {
    try {
      await navigator.clipboard.writeText(syncShareViewerUrl(rec.shareId));
      setCopied(rec.shareId);
      setTimeout(() => setCopied(null), 2000);
    } catch { setErr('コピーできませんでした'); }
  };
  const revoke = async (rec: SyncShareRecord) => {
    setConfirmRevoke(null);
    try {
      await revokeSyncShare(rec.shareId);
      showToast({ body: '共有を取り消しました。AI 用のトークンも使えなくなります', isAutoHide: true });
    } catch (e) { setErr(errorMessage(e)); }
    refresh();
  };

  return (
    <section data-testid="tl-sync-share">
      <Heading level={4}>同期するReadOnly共有(新)</Heading>
      <Text size="sm" color="secondary" textWrap="pretty">
        最後のクラウド同期の内容を、パスコードを知っている人が ReadOnly で見られます。非表示にした項目とごみ箱の項目は含みません。同期するたびに更新されます (リアルタイムではありません)。
      </Text>
      <Text size="sm" color={status && !status.ok ? 'accent' : 'secondary'} data-testid="tl-sync-share-status">
        {status?.ok || status?.syncedAt ? `最終同期: ${when(status?.syncedAt)}` : '最終同期: まだありません'}
        {status && !status.ok ? ` ・ 共有は更新されていません${status.error ? ` (${status.error})` : ''}` : ''}
      </Text>
      <Button label="いま同期する" size="sm" variant="secondary" isDisabled={busy} onClick={syncNow} data-testid="tl-sync-share-sync" />
      {err && <Banner status="error" title={err} collapsible={false} data-testid="tl-sync-share-error" />}
      <TextInput label="題名" value={title} onChange={setTitle} width="100%" data-testid="tl-sync-share-title" />
      <TextInput label="パスコード (必須。6 文字以上。別の経路で相手に伝えてください)" type="password" value={passcode} onChange={setPasscode} width="100%" autoComplete="off" data-testid="tl-sync-share-pass" />
      {passErr && <Text size="sm" color="accent">{passErr}</Text>}
      <SegmentedControl label="有効期限" value={expiry} onChange={(v) => setExpiry(v as typeof expiry)} data-testid="tl-sync-share-expiry">
        <SegmentedControlItem value="7" label="7 日" />
        <SegmentedControlItem value="30" label="30 日" />
        <SegmentedControlItem value="none" label="なし" />
      </SegmentedControl>
      <Button label={busy ? '作成中…' : '共有を作成'} variant="primary" isDisabled={!canCreate} onClick={create} data-testid="tl-sync-share-create" />
      {shares?.map((s) => (
        <div key={s.shareId} data-testid="tl-sync-share-row">
          <Text weight="semibold">{s.title}</Text>
          <Text size="sm" color="secondary">{`${STATE_LABEL[s.state]} ・ 閲覧 ${s.views} 回${s.lastViewedAt ? ` ・ 最終閲覧 ${when(s.lastViewedAt)}` : ''}${s.expiresAt ? ` ・ 期限 ${when(s.expiresAt)}` : ''}`}</Text>
          {s.state === 'active' && (
            <>
              <Button label={copied === s.shareId ? 'コピーしました' : 'URLをコピー'} size="sm" onClick={() => void copy(s)} />
              <Button label="取り消す" size="sm" variant="secondary" onClick={() => setConfirmRevoke(s)} data-testid="tl-sync-share-revoke" />
              <SyncAiAccess shareId={s.shareId} />
            </>
          )}
        </div>
      ))}
      {shares && shares.length === 0 && <Text size="sm" color="secondary">まだ共有はありません。</Text>}
      <span className="with-icon"><AppIcon name="lock" size={16} /><Text size="sm" color="secondary" textWrap="pretty">URL にパスコードは含まれません。URL とパスコードを知っている人は誰でも読めます。取り消しても、すでに保存・印刷された内容は回収できません。</Text></span>
      <AlertDialog
        isOpen={!!confirmRevoke}
        onOpenChange={(o) => { if (!o) setConfirmRevoke(null); }}
        title="この共有を取り消しますか?"
        description="以後のアクセスを直ちに拒否します。この共有に紐づく AI 用のトークンも使えなくなります。"
        actionLabel="取り消す"
        cancelLabel="キャンセル"
        onAction={() => confirmRevoke && void revoke(confirmRevoke)}
      />
    </section>
  );
}
