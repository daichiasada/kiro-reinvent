import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { OverlayIconButton } from '../ui/ZoomFrame';
import { Spinner } from '@astryxdesign/core/Spinner';
import { cropSource, isFullCrop, loadPhotoEntry, replaceCaptionPhoto, restoreCaptionPhoto } from '../lib/captionPhoto';
import { errorMessage } from '../lib/aws';
import { run, type Entry } from '../lib/db';
import { CaptionPhotoReview } from './CaptionPhotoReview';

/**
 * Issue #25: トリミングをあとから行う。保存済みの写真 (id) を切り出し画面で開き、保存すると同じ id の写真を差し替える
 * (時刻・字幕メモ・所属は変わらない)。範囲を変えずに保存したときと、キャンセルしたときは何も書き換えない。
 * 修正: 最初のトリミングの前の写真は photoOriginal に残り、「元に戻す」で戻せる。切り出し画面は、いつでも保存済みの元の写真
 * (なければ今の写真) から始まるので、トリミング範囲を広げ直せる。画面は呼び出し側が持つ古い画像ではなく、開く時点の保存内容を読む。
 * 元の写真と同じ範囲 (全体) で保存すると、再エンコードせず元の写真そのものに戻す。
 */
export function PhotoCropper({ id, onDone }: { id: string; onDone: (replaced?: Blob) => void }) {
  const [entry, setEntry] = useState<Entry | null | undefined>(undefined);
  // The bottom tab bar (App level) would cover the crop screen's save/cancel row in the memo; hide it while open.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.cropOpen = '1';
    return () => { delete root.dataset.cropOpen; };
  }, []);
  useEffect(() => {
    let alive = true;
    void loadPhotoEntry(id).then((e) => alive && setEntry(e ?? null)).catch(() => alive && setEntry(null));
    return () => { alive = false; };
  }, [id]);
  if (entry === undefined) return <div className="cap-review" role="status"><Spinner label="読み込み中" /></div>;
  if (entry === null) {
    return (
      <div className="cap-review" role="alert" data-testid="cap-crop-missing">
        <p>写真が見つかりません</p>
        <Button label="閉じる" onClick={() => onDone()} data-testid="cap-crop-missing-close" />
      </div>
    );
  }
  return (
    <CaptionPhotoReview
      photo={cropSource(entry)!}
      onCancel={() => onDone()}
      onSave={async (cropped, rect) => {
        if (isFullCrop(rect)) {
          // Whole picture: nothing to crop. If a crop was made before, this puts the original back; otherwise no write.
          onDone(entry.photoOriginal ? await restoreCaptionPhoto(id) : undefined);
          return;
        }
        await replaceCaptionPhoto(id, cropped);
        onDone(cropped);
      }}
    />
  );
}

/** 元に戻す: shown only while the entry still has its pre-crop original. `refresh` changes after a crop to re-check. */
export function RestoreOriginalButton({ id, refresh = 0, onRestored, testId, iconOnly }: { id: string; refresh?: number; onRestored: (blob?: Blob) => void; testId: string; iconOnly?: boolean }) {
  const [has, setHas] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void run<Entry | undefined>('entries', 'readonly', (s) => s.get(id)).then((e) => alive && setHas(!!e?.photoOriginal)).catch(() => alive && setHas(false));
    return () => { alive = false; };
  }, [id, refresh]);
  if (!has && !err) return null;
  const doRestore = async () => {
    setBusy(true);
    setErr(null);
    try {
      const b = await restoreCaptionPhoto(id);
      setHas(false);
      onRestored(b);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {iconOnly ? (
        <OverlayIconButton icon="undo" label="元に戻す" busy={busy} onClick={() => void doRestore()} testId={testId} />
      ) : (
        <Button label="元に戻す" size="sm" variant="secondary" isLoading={busy} onClick={doRestore} data-testid={testId} />
      )}
      {err && <span role="alert" data-testid={`${testId}-error`}>{err}</span>}
    </>
  );
}
