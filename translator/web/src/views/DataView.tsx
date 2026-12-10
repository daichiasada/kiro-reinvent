import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../lib/aws';
import {
  CAM_MAX_SHOTS, CONV_MAX_SESSIONS, deleteAllAsk, deleteAllCam, deleteAllConv, formatBytes, usage, type Usage, type UsageKind,
} from '../lib/history';
import { deleteAllCaptionTexts, deleteAllOps } from '../lib/oplog/log';
import { deleteAllTimeline } from '../lib/timeline/locLog';
import { isMcpConfigured } from '../lib/mcpToken';
import { BackupPanel } from '../ui/BackupPanel';
import { DedupePanel } from '../ui/DedupePanel';
import { TrashPanel } from '../ui/TrashPanel';
import { PhotoHashPanel } from '../ui/PhotoHashPanel';
import { McpTokenPanel } from '../ui/McpTokenPanel';
import { OplogSwitch } from '../ui/OplogSwitch';
import { RecordSwitch } from '../ui/RecordSwitch';
import { AppIcon, type IconKey } from '../ui/icons';
import './talk.css';

type Deletable = Exclude<UsageKind, 'memo'>;
const KINDS: { id: UsageKind; label: string; icon: IconKey; unit: string; note: string }[] = [
  { id: 'conv', label: '会話の履歴', icon: 'chat', unit: '件', note: `文字のみ。最新 ${CONV_MAX_SESSIONS} 件まで` },
  { id: 'cam', label: 'カメラの履歴', icon: 'camera', unit: '枚', note: `シャッターと AI 解説の写真。最新 ${CAM_MAX_SHOTS} 枚まで` },
  { id: 'ask', label: '質問の履歴', icon: 'search', unit: '件', note: '質問と回答、出典' },
  { id: 'timeline', label: 'タイムラインの位置記録', icon: 'pin', unit: '件', note: '位置の記録と編集内容。端末内のみ' },
  { id: 'oplog', label: '操作の記録', icon: 'history', unit: '件', note: '字幕・翻訳モード・音声操作・おすすめ・報告書を使った記録。最新 5,000 件まで。端末内のみ。過去のおすすめ・報告書は元データから復元して表示するため、ここで消してもタイムラインに残ります(おすすめ・報告書の元データを消すと消えます)' },
  { id: 'captions', label: '字幕の本文', icon: 'captions', unit: '回分', note: '字幕で聞いた英語と日本語の文字だけ (音声なし)。合計 2 MB まで、古いものから消えます' },
  { id: 'memo', label: 'メモ', icon: 'notebook', unit: '件', note: 'メモ画面で 1 件ずつ削除できます' },
];
const CLEAR: Record<Deletable, () => Promise<unknown>> = { conv: deleteAllConv, cam: deleteAllCam, ask: deleteAllAsk, timeline: deleteAllTimeline, oplog: deleteAllOps, captions: deleteAllCaptionTexts };

/** データ管理: how much each kind of on-device data uses, and bulk delete for the histories. */
export function DataView() {
  const [u, setU] = useState<Usage | null>(null);
  const [confirm, setConfirm] = useState<Deletable | null>(null);
  const [trashKey, setTrashKey] = useState(0);
  const showToast = useToast();
  const refresh = useCallback(() => usage().then(setU), []);
  useEffect(() => void refresh(), [refresh]);

  const kindOf = (id: UsageKind) => KINDS.find((k) => k.id === id)!;
  const clear = async (id: Deletable) => {
    setConfirm(null);
    try {
      await CLEAR[id]();
      showToast({ body: `${kindOf(id).label}をすべて削除しました`, isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
    await refresh();
  };

  if (!u) return <p className="empty"><Spinner label="読み込み中" /></p>;
  return (
    <div className="data">
      <span className="with-icon note-lock">
        <AppIcon name="lock" size={16} />
        <Text color="secondary" textWrap="pretty">履歴とメモは、初期設定ではこのスマホの中だけに保存されます。クラウドバックアップをオンにして実行した分だけ、非公開の保存先にも残ります。削除すると元に戻せません。</Text>
      </span>
      <List hasDividers aria-label="データの種類">
        {KINDS.map((k) => {
          const x = u.kinds[k.id];
          return (
            <ListItem
              key={k.id}
              label={k.label}
              description={<Text size="sm" color="secondary" textWrap="pretty">{`${x.count} ${k.unit} ・ 約 ${formatBytes(x.bytes)} ・ ${k.note}`}</Text>}
              startContent={<AppIcon name={k.icon} size={24} />}
              endContent={k.id !== 'memo' ? (
                <Button label="一括削除" variant="destructive" isDisabled={!x.count} onClick={() => setConfirm(k.id as Deletable)} data-testid={`data-clear-${k.id}`} />
              ) : undefined}
              data-testid={`data-${k.id}`}
            />
          );
        })}
      </List>
      <Heading level={3}>タイムラインの位置記録</Heading>
      <RecordSwitch />
      <Heading level={3}>操作の記録</Heading>
      <OplogSwitch />
      <Heading level={3}>クラウドバックアップ</Heading>
      <BackupPanel onChanged={refresh} />
      {isMcpConfigured() && <McpTokenPanel />}
      <Heading level={3}>写真の照合データ</Heading>
      <PhotoHashPanel />
      <Heading level={3}>重複した写真を探す</Heading>
      <DedupePanel onTrashed={() => setTrashKey((k) => k + 1)} />
      <Heading level={3}>ごみ箱</Heading>
      <TrashPanel reloadKey={trashKey} onChanged={refresh} />
      <Heading level={3}>このアプリ全体</Heading>
      <Text data-testid="data-total" textWrap="pretty">
        {u.estimate
          ? `使用量 約 ${formatBytes(u.estimate.usage)} / 空き容量の目安 ${formatBytes(u.estimate.quota)} (アプリ本体のキャッシュを含む)`
          : 'このブラウザは使用量を表示できません'}
      </Text>
      <Text size="sm" color="secondary" textWrap="pretty">
        {u.persisted ? 'ブラウザに「消さない」よう依頼済みです (容量不足でも自動では消されません)。' : '容量が足りなくなると、ブラウザが古いデータを消すことがあります。'}
      </Text>
      <AlertDialog
        isOpen={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? `${kindOf(confirm).label}をすべて削除しますか?` : ''}
        description="このスマホから完全に削除され、元に戻せません。メモに送った内容は残ります。"
        actionLabel="すべて削除"
        cancelLabel="キャンセル"
        onAction={() => confirm && clear(confirm)}
      />
    </div>
  );
}
