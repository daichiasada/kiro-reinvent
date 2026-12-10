import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { HOLD_REASON, listTrash, purgeTrashRow, restoreFromTrash, trashVerdict, type TrashRow } from '../lib/trash';
import { TRASH_DAYS } from '../lib/trashPlan';
import './DedupePanel.css';

const stamp = (t: number) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** ごみ箱 (Issue #39 step 8): photos removed as duplicates. 戻す puts one back exactly; 今すぐ完全に削除 asks its own confirm. */
export function TrashPanel({ reloadKey = 0, onChanged }: { reloadKey?: number; onChanged?: () => void }) {
  const [rows, setRows] = useState<TrashRow[] | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const urlRef = useRef<string[]>([]);
  const showToast = useToast();

  const load = useCallback(async () => {
    const r = await listTrash().catch(() => [] as TrashRow[]);
    urlRef.current.forEach((u) => URL.revokeObjectURL(u));
    urlRef.current = [];
    const out: Record<string, string> = {};
    for (const x of r) if (x.photo) { const u = URL.createObjectURL(x.photo); urlRef.current.push(u); out[x.id] = u; }
    setUrls(out);
    setRows(r);
  }, []);
  useEffect(() => void load(), [load, reloadKey]);
  useEffect(() => () => urlRef.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const restore = async (id: string) => {
    try {
      const o = await restoreFromTrash(id);
      showToast({
        body: o === 'restored' ? '写真を戻しました' : o === 'exists' ? '同じ写真がすでにメモにあるため、戻しませんでした (ごみ箱には残しています)' : 'ごみ箱に見つかりませんでした',
        isAutoHide: true,
      });
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
    await load();
    onChanged?.();
  };
  const purge = async (id: string) => {
    setConfirm(null);
    try {
      await purgeTrashRow(id);
      showToast({ body: '完全に削除しました', isAutoHide: true });
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
    await load();
    onChanged?.();
  };

  return (
    <VStack gap={2} paddingInline={1} data-testid="trash-panel">
      <Text size="sm" color="secondary" textWrap="pretty">{`重複として消した写真は、ここに ${TRASH_DAYS} 日間残ります。「戻す」で元のメモに戻せます。期限を過ぎ、バックアップ済みの写真は、アプリを開いたときに完全に消えます。`}</Text>
      {rows && !rows.length && <Text size="sm" color="secondary" data-testid="trash-empty">ごみ箱は空です。</Text>}
      {!!rows?.length && <Text size="sm" data-testid="trash-count" role="status">{`ごみ箱の写真: ${rows.length} 枚`}</Text>}
      <ul className="dd-members" aria-label="ごみ箱の写真">
        {rows?.map((r) => (
          <li className="dd-member" key={r.id} data-testid={`trash-item-${r.id}`}>
            {urls[r.id] ? <img className="dd-thumb" src={urls[r.id]} alt={`${stamp(r.takenAt ?? r.at)} の写真`} decoding="async" /> : <span className="dd-missing"><Text size="sm" color="secondary">写真なし</Text></span>}
            <Text size="sm" color="secondary" data-testid={`trash-deleted-${r.id}`}>{`消した日時: ${stamp(r.deletedAt)}`}</Text>
            <Text size="sm" color="secondary" data-testid={`trash-purge-at-${r.id}`}>{`完全に消える日時: ${stamp(r.purgeAt)}`}</Text>
            {Date.now() >= r.purgeAt && trashVerdict(r) !== 'purge' && (
              <Text size="sm" role="status" data-testid={`trash-hold-${r.id}`} textWrap="pretty">{`自動削除を保留中: ${HOLD_REASON[trashVerdict(r)] || '確認中です'}`}</Text>
            )}
            <Button label="戻す" variant="secondary" onClick={() => void restore(r.id)} data-testid={`trash-restore-${r.id}`} />
            <Button label="今すぐ完全に削除" variant="destructive" onClick={() => setConfirm(r.id)} data-testid={`trash-purge-${r.id}`} />
          </li>
        ))}
      </ul>
      <AlertDialog
        isOpen={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="この写真を完全に削除しますか?"
        description="ごみ箱から消え、元に戻せません。"
        actionLabel="完全に削除"
        cancelLabel="キャンセル"
        onAction={() => confirm && void purge(confirm)}
      />
    </VStack>
  );
}
