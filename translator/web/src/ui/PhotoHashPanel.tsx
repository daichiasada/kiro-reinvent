import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { backfillHashes, unhashedIds } from '../lib/photoHashStore';

/** One tap handles at most this many photos, so a big library never ties up the phone for long. Tap again for the rest. */
export const HASH_CAP_PER_TAP = 300;

/** 写真の照合データを作る (Issue #39): adds the fingerprint used to find duplicate photos. Never changes a photo. */
export function PhotoHashPanel() {
  const [ids, setIds] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const ac = useRef<AbortController | null>(null);
  const showToast = useToast();
  const refresh = useCallback(() => unhashedIds().then(setIds).catch(() => setIds([])), []);
  useEffect(() => void refresh(), [refresh]);

  const start = async () => {
    setConfirm(false);
    if (!ids?.length) return;
    const c = (ac.current = new AbortController());
    setProg({ done: 0, total: Math.min(ids.length, HASH_CAP_PER_TAP) });
    try {
      const r = await backfillHashes(ids, { limit: HASH_CAP_PER_TAP, signal: c.signal, onProgress: (done, total) => setProg({ done, total }) });
      showToast({ body: r.cancelled ? `${r.done} 枚で中止しました` : `${r.done} 枚の照合データを作りました${r.failed ? ` (${r.failed} 枚は作れませんでした)` : ''}`, isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
    setProg(null);
    ac.current = null;
    await refresh();
  };

  const n = ids?.length ?? 0;
  return (
    <VStack gap={1} paddingInline={1}>
      <Text size="sm" color="secondary" textWrap="pretty" data-testid="hash-count">
        {ids === null ? '確認中' : n ? `照合データのない写真: ${n} 枚。重複写真を探すために使います。写真そのものは変わりません。` : '照合データのない写真はありません。'}
      </Text>
      {prog ? (
        <HStack gap={2} wrap="wrap">
          <Text size="sm" data-testid="hash-progress" role="status">{`作成中 ${prog.done} / ${prog.total} 枚`}</Text>
          <Button label="中止" variant="secondary" onClick={() => ac.current?.abort()} data-testid="hash-cancel" />
        </HStack>
      ) : (
        <Button label="写真の照合データを作る" isDisabled={!n} onClick={() => setConfirm(true)} data-testid="hash-start" />
      )}
      <AlertDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={`${Math.min(n, HASH_CAP_PER_TAP)} 枚の照合データを作りますか?`}
        description={`写真は変更も削除もしません。1 回で最大 ${HASH_CAP_PER_TAP} 枚まで、途中で中止できます。残りはもう一度押してください。`}
        actionLabel="作る"
        cancelLabel="キャンセル"
        onAction={() => void start()}
      />
    </VStack>
  );
}
