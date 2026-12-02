import { useEffect } from 'react';
import { isFullCrop, replaceCaptionPhoto } from '../lib/captionPhoto';
import { CaptionPhotoReview } from './CaptionPhotoReview';

/**
 * Issue #25: トリミングをあとから行う。保存済みの写真 (id) を切り出し画面で開き、保存すると同じ id の写真を差し替える
 * (時刻・字幕メモ・所属は変わらない)。範囲を変えずに保存したときと、キャンセルしたときは何も書き換えない。
 * 元の写真は残さない (切り出したあとは戻せない。さらに切り出すことはできる)。
 */
export function PhotoCropper({ id, photo, onDone }: { id: string; photo: Blob; onDone: (replaced?: Blob) => void }) {
  // The bottom tab bar (App level) would cover the crop screen's save/cancel row in the memo; hide it while open.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.cropOpen = '1';
    return () => { delete root.dataset.cropOpen; };
  }, []);
  return (
    <CaptionPhotoReview
      photo={photo}
      onCancel={() => onDone()}
      onSave={async (cropped, rect) => {
        if (isFullCrop(rect)) {
          onDone();
          return;
        }
        await replaceCaptionPhoto(id, cropped);
        onDone(cropped);
      }}
    />
  );
}
