import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { OverlayIconButton } from '../ui/ZoomFrame';
import { Spinner } from '@astryxdesign/core/Spinner';
import { cropSourceTurned, isFullCrop, loadPhotoEntry, replaceCaptionPhoto, restoreCaptionPhoto, rotateCaptionPhoto } from '../lib/captionPhoto';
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
  // Issue #37: the crop starts from the kept original WITH the entry's rotation applied (rotate + crop combine).
  const [source, setSource] = useState<Blob | undefined>(undefined);
  // The bottom tab bar (App level) would cover the crop screen's save/cancel row in the memo; hide it while open.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.cropOpen = '1';
    return () => { delete root.dataset.cropOpen; };
  }, []);
  useEffect(() => {
    let alive = true;
    void loadPhotoEntry(id)
      .then(async (e) => {
        const src = e ? await cropSourceTurned(e) : undefined;
        if (alive) { setSource(src); setEntry(e ?? null); }
      })
      .catch(() => alive && setEntry(null));
    return () => { alive = false; };
  }, [id]);
  if (entry === undefined || (entry && !source)) return <div className="cap-review" role="status"><Spinner label="読み込み中" /></div>;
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
      photo={source!}
      onCancel={() => onDone()}
      onSave={async (cropped, rect) => {
        if (isFullCrop(rect) && !(entry.rotation && entry.rotation % 360)) {
          // Whole picture: nothing to crop. If a crop was made before, this puts the original back; otherwise no write.
          // (A rotated photo is different: "whole" is the rotated original, saved below, not the unrotated original.)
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

/** Issue #37: 回転 icon buttons for the thumbnail overlay, next to トリミング. 右に回転 turns the photo 90 degrees clockwise; with
 * `both`, 左に回転 is offered too. Non-destructive (see rotateCaptionPhoto): 元に戻す gives back the original bytes. */
export function RotatePhotoButtons({ id, both, onRotated, testId }: { id: string; both?: boolean; onRotated: () => void; testId: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async (step: 90 | -90) => {
    setBusy(true);
    setErr(null);
    try {
      await rotateCaptionPhoto(id, step);
      onRotated();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {both && <OverlayIconButton icon="rotateLeft" label="左に回転" busy={busy} onClick={() => void go(-90)} testId={`${testId}-left`} />}
      <OverlayIconButton icon="rotate" label="右に回転" busy={busy} onClick={() => void go(90)} testId={both ? `${testId}-right` : testId} />
      {err && <span role="alert" className="rotate-err" data-testid={`${testId}-error`}>{err}</span>}
    </>
  );
}
