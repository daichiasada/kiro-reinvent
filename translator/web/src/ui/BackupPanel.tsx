import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { backupNow, isAutoBackup, isBackupConfigured, lastBackupAt, remoteInfo, restoreNow, setAutoBackup } from '../lib/backup';
import { SHARE_SYNC_STATUS_EVENT, isShareSyncConfigured, shareSyncStatus, type ShareSyncStatus } from '../lib/shareSync/publishAws';
import { AppIcon } from './icons';
import '../views/place.css'; // .switch-row padding

const when = (t: number | null) => (t ? new Date(t).toLocaleString('ja-JP') : 'まだありません');

/** クラウドバックアップ: opt-in copy of the on-device data, so clearing the browser's site data does not lose it. */
export function BackupPanel({ onChanged }: { onChanged: () => void }) {
  const [auto, setAuto] = useState(isAutoBackup);
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState(lastBackupAt);
  const [remote, setRemote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [share, setShare] = useState<ShareSyncStatus | null>(shareSyncStatus);
  const showToast = useToast();
  const ok = isBackupConfigured();

  useEffect(() => {
    if (!ok) return;
    remoteInfo()
      .then((r) => setRemote(r ? `${when(r.createdAt)} ・ ${r.rows} 件 ・ 写真 ${r.photos} 枚${r.handsonLabs || r.handsonShots ? ` ・ ハンズオン ${r.handsonLabs} 件 (画面 ${r.handsonShots} 枚)` : ''}` : 'まだありません'))
      .catch(() => setRemote('確認できませんでした'));
  }, [ok, last]);

  useEffect(() => {
    // The backup does not wait for the share publish; its result arrives later.
    const on = () => setShare(shareSyncStatus());
    window.addEventListener(SHARE_SYNC_STATUS_EVENT, on);
    return () => window.removeEventListener(SHARE_SYNC_STATUS_EVENT, on);
  }, []);

  if (!ok) return <Text color="secondary" size="sm">この環境ではクラウドバックアップを使えません。</Text>;

  const task = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      showToast({ body: await fn(), isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const doBackup = () =>
    task('backup', async () => {
      const r = await backupNow((d, t) => setBusy(`backup ${d}/${t}`));
      setLast(r.at);
      setShare(shareSyncStatus());
      return `バックアップしました (${r.rows} 件、写真 ${r.photos} 枚${r.handsonLabs || r.handsonShots ? `、ハンズオン ${r.handsonLabs} 件 (画面 ${r.handsonShots} 枚)` : ''})`;
    });
  const doRestore = () =>
    task('restore', async () => {
      const r = await restoreNow((d, t) => setBusy(`restore ${d}/${t}`));
      return r.added ? `${r.added} 件を復元しました` : '復元するデータはありませんでした (この端末にすべてあります)';
    });
  const progress = busy?.split(' ')[1];

  return (
    <div className="rec-box" data-testid="backup-box">
      <div className="switch-row">
        <Switch
          label="起動時に自動でバックアップ (12 時間に 1 回)"
          value={auto}
          onChange={(v) => { setAuto(v); setAutoBackup(v); }}
          labelIcon="database"
          data-testid="backup-auto"
        />
      </div>
      <VStack gap={1} paddingInline={1}>
        <Text size="sm" color="secondary" data-testid="backup-last">この端末の最終バックアップ: {when(last)}</Text>
        <Text size="sm" color="secondary" data-testid="backup-remote">クラウドの内容: {remote ?? '確認中'}</Text>
        {isShareSyncConfigured() && share && (
          <Text size="sm" color={share.ok ? 'secondary' : 'accent'} data-testid="backup-share-sync">
            {share.ok ? `共有の最終同期: ${when(share.syncedAt ?? null)}` : `共有は更新されていません (最終同期 ${when(share.syncedAt ?? null)})${share.error ? `: ${share.error}` : ''}`}
          </Text>
        )}
      </VStack>
      <HStack gap={2} wrap="wrap" paddingBlock={2} paddingInline={1}>
        <Button
          label={busy?.startsWith('backup') ? `バックアップ中 ${progress ?? ''}` : '今すぐバックアップ'}
          isDisabled={!!busy}
          onClick={doBackup}
          data-testid="backup-now"
        />
        <Button
          label={busy?.startsWith('restore') ? `復元中 ${progress ?? ''}` : 'クラウドから復元'}
          variant="secondary"
          isDisabled={!!busy}
          onClick={() => setConfirm(true)}
          data-testid="backup-restore"
        />
      </HStack>
      <span className="with-icon">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">
          オンにしてバックアップしたときだけ、このアカウント専用の非公開の保存先 (米国西部) に、履歴・メモ・写真・位置記録・操作記録・ハンズオンの記録を送ります。他の人は読めません。復元は、この端末にないものだけを追加し、今あるデータは消しません。端末で消した写真は次のバックアップでクラウドからも消えます。
        </Text>
      </span>
      <AlertDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title="クラウドから復元しますか?"
        description="この端末にないデータだけを追加します。今あるデータは変わりません。"
        actionLabel="復元する"
        cancelLabel="キャンセル"
        onAction={() => { setConfirm(false); void doRestore(); }}
      />
    </div>
  );
}
