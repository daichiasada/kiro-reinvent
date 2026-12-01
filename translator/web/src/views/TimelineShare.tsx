import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { isShareConfigured, listShares, publishShare, revokeShare, shareViewerUrl, type ShareRecord } from '../lib/share';
import type { TimelineData } from '../lib/timeline/load';
import type { Override, TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { AppIcon } from './TimelineParts';

interface Props {
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
  items: TimelineItem[];
  overrides: Override[];
  data: TimelineData | null;
}

/** 共有リンク (Issue #4): publish a read-only snapshot of the whole timeline, manage existing links, revoke. */
export function TimelineShare({ isOpen, onOpenChange, items, overrides, data }: Props) {
  const [shares, setShares] = useState<ShareRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [justPublished, setJustPublished] = useState<ShareRecord | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ShareRecord | null>(null);
  const showToast = useToast();
  const configured = isShareConfigured();
  const hiddenCount = overrides.filter((o) => o.shareHidden).length;

  const refresh = () => {
    if (!configured) return;
    setErr(null);
    listShares().then(setShares, (e: Error) => setErr(errorMessage(e)));
  };
  useEffect(() => { if (isOpen) refresh(); }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const publish = async () => {
    if (!data) return;
    setBusy(true);
    setErr(null);
    try {
      const rec = await publishShare(items, overrides, data);
      setJustPublished(rec);
      refresh();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (shareId: string) => {
    try {
      await navigator.clipboard.writeText(shareViewerUrl(shareId));
      setCopied(shareId);
      showToast({ body: 'リンクをコピーしました', isAutoHide: true });
      setTimeout(() => setCopied(null), 2000);
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };
  const revoke = async (rec: ShareRecord) => {
    setConfirmRevoke(null);
    try {
      await revokeShare(rec.shareId);
      showToast({ body: '共有を取り消しました', isAutoHide: true });
      refresh();
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="共有リンク" height="tall">
      <div className="sheet-col" data-testid="tl-share-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="link" size={20} color="accent" />共有リンク</span></Heading>
        {!configured ? (
          <Banner status="info" title="この環境ではまだ使えません" description="共有リンクの機能がデプロイされていません。" collapsible={false} />
        ) : (
          <>
            <Banner
              status="warning"
              title="発行する前に確認してください"
              description={`タイムライン全体 (写真を含む) のコピーを、リンクを知っている人なら誰でも見られる形で保存します。リンクは本人を特定しない代わりに、教えた相手以外にも開かれる可能性があります。本当に見せたい相手にだけ渡してください。${hiddenCount ? `「共有に出さない」にした ${hiddenCount} 件は含みません。` : ''}`}
              collapsible={false}
              data-testid="tl-share-notice"
            />
            <Text size="sm" color="secondary" textWrap="pretty">
              発行した時点の内容で固定されます (スナップショット)。あとでメモを直したり写真を消したりしても、発行済みのリンクの内容は変わりません。各項目の詳細から「共有に出さない」を選ぶと、次に発行するリンクにはその項目が入りません (このスマホの表示は変わりません)。
            </Text>
            <Button label={busy ? '発行中…' : '今の内容で発行する'} icon={iconEl('link')} variant="primary" isLoading={busy} onClick={() => void publish()} data-testid="tl-share-publish" />
            {err && <Banner status="error" title="処理できませんでした" description={err} collapsible={false} />}
            {justPublished && (
              <Banner
                status="success"
                title="発行しました"
                description={shareViewerUrl(justPublished.shareId)}
                collapsible={false}
                data-testid="tl-share-new-url"
              />
            )}

            <Heading level={4}>発行済みの共有</Heading>
            {shares === null ? (
              <Spinner size="sm" label="読み込み中" />
            ) : shares.length === 0 ? (
              <Text size="sm" color="secondary">まだ発行していません。</Text>
            ) : (
              <List hasDividers aria-label="発行済みの共有">
                {shares.map((s) => (
                  <ListItem
                    key={s.shareId}
                    label={new Date(s.createdAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    description={<Text size="sm" color="secondary">{`${s.itemCount} 件・写真 ${s.photoCount} 枚`}</Text>}
                    startContent={<AppIcon name="link" size={24} />}
                    endContent={
                      <span className="row">
                        <Button label={copied === s.shareId ? 'コピー済' : 'リンクをコピー'} size="sm" icon={iconEl(copied === s.shareId ? 'check' : 'copy')} onClick={() => void copy(s.shareId)} data-testid="tl-share-copy" />
                        <Button label="取り消す" size="sm" variant="destructive" onClick={() => setConfirmRevoke(s)} data-testid="tl-share-revoke" />
                      </span>
                    }
                    data-testid="tl-share-row"
                  />
                ))}
              </List>
            )}
          </>
        )}
      </div>
      <AlertDialog
        isOpen={!!confirmRevoke}
        onOpenChange={(o) => !o && setConfirmRevoke(null)}
        title="この共有を取り消しますか?"
        description="このリンクはそれ以上見られなくなります。すでに開いていた人も、これ以上は見られません。元に戻せません。"
        actionLabel="取り消す"
        cancelLabel="キャンセル"
        onAction={() => confirmRevoke && void revoke(confirmRevoke)}
      />
    </BottomSheet>
  );
}
