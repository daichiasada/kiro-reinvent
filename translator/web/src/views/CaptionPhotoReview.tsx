import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { usePanGesture } from '@astryxdesign/core/hooks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { cropJpeg, FULL_CROP, dragBox, dragCorner, isFullCrop, type CropRect } from '../lib/captionPhoto';
import { detectAndTranslate, type Frame, type TextBox } from '../lib/vision';
import { iconEl } from '../ui/icons';
import { ArLabels } from './ArLabels';
import './talk.css';

const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
type Corner = (typeof CORNERS)[number];

/** One corner handle: on a drag, resizes the crop box from a snapshot of its rect taken when the drag began
 * (so the resize is relative to translation, not to the moving rect it is also updating). */
function Handle({ corner, stage, rect, setRect }: { corner: Corner; stage: { w: number; h: number }; rect: CropRect; setRect: (r: CropRect) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const base = useRef<CropRect>(rect);
  usePanGesture(ref, {
    onPan: (e) => {
      if (!stage.w || !stage.h) return;
      if (e.state === 'began') base.current = rect;
      setRect(dragCorner(base.current, corner, e.translation.x / stage.w, e.translation.y / stage.h));
    },
  });
  const nudge = (ddx: number, ddy: number) => setRect(dragCorner(rect, corner, ddx, ddy));
  return (
    <button
      ref={ref}
      type="button"
      className={`crop-handle crop-${corner}`}
      aria-label={`切り出し範囲の${{ nw: '左上', ne: '右上', sw: '左下', se: '右下' }[corner]}の角`}
      data-testid={`crop-handle-${corner}`}
      onKeyDown={(e) => {
        const step = 0.02;
        if (e.key === 'ArrowLeft') nudge(-step, 0);
        else if (e.key === 'ArrowRight') nudge(step, 0);
        else if (e.key === 'ArrowUp') nudge(0, -step);
        else if (e.key === 'ArrowDown') nudge(0, step);
        else return;
        e.preventDefault();
      }}
    />
  );
}

/**
 * Crop screen for a photo taken in the 字幕 tab (Issue #1; since Issue #25 it opens later, on a saved photo, not at capture): trim the frame down to the slide
 * (the AR capture includes whatever else the camera saw), and optionally check the English with the same
 * OCR + translate overlay the カメラ tab uses, without leaving this screen or disturbing the captions underneath.
 */
export function CaptionPhotoReview({ photo, onSave, onRetake, onCancel }: {
  photo: Blob;
  onSave: (cropped: Blob, rect: CropRect) => Promise<void>;
  onRetake?: () => void;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState<string>();
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [rect, setRect] = useState<CropRect>(FULL_CROP);
  const boxDragBase = useRef<CropRect>(FULL_CROP);
  const [translating, setTranslating] = useState(false);
  const [boxes, setBoxes] = useState<TextBox[] | null>(null);
  const [selected, setSelected] = useState<TextBox | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const u = URL.createObjectURL(photo);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [photo]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const boxRef = useRef<HTMLDivElement>(null);
  usePanGesture(boxRef, {
    onPan: (e) => {
      if (!stage.w || !stage.h) return;
      if (e.state === 'began') boxDragBase.current = rect;
      setRect(dragBox(boxDragBase.current, e.translation.x / stage.w, e.translation.y / stage.h));
    },
  });

  const translate = async () => {
    setTranslating(true);
    setTranslateError(null);
    try {
      const bytes = new Uint8Array(await photo.arrayBuffer());
      const frame: Frame = { bytes, width: natural.w, height: natural.h, url: url ?? '' };
      setBoxes(await detectAndTranslate(frame));
    } catch (err) {
      setTranslateError(errorMessage(err));
    } finally {
      setTranslating(false);
    }
  };
  // Starts automatically as soon as the photo has a known size, so the English-to-Japanese overlay appears
  // without a tap (the "リアルタイムで翻訳" half of Issue #1). The crop handles stay reachable by hiding the
  // overlay (the 翻訳を隠す button below), since the crop box and the OCR boxes occupy the same stage.
  const autoTranslated = useRef(false);
  useEffect(() => {
    if (autoTranslated.current || !natural.w || !natural.h) return;
    autoTranslated.current = true;
    void translate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [natural.w, natural.h]);

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const cropped = await cropJpeg(photo, rect);
      await onSave(cropped, rect);
    } catch (err) {
      setSaveError(errorMessage(err));
      setSaving(false);
    }
  };

  const full = isFullCrop(rect);
  return (
    <div className="cap-review" data-testid="cap-review">
      <div className="cap-review-stage" ref={stageRef}>
        {url && (
          <img
            src={url}
            alt="撮った写真"
            data-testid="cap-review-img"
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
        )}
        {boxes && <ArLabels boxes={boxes} width={natural.w} height={natural.h} stage={stage} selectedId={selected?.id} onSelect={setSelected} />}
        {!boxes && (
          <>
            <div className="crop-mask" style={{ clipPath: maskPath(rect) }} />
            <div
              className="crop-box"
              ref={boxRef}
              data-testid="crop-box"
              style={{ left: `${rect.left * 100}%`, top: `${rect.top * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
            >
              {CORNERS.map((c) => (
                <Handle key={c} corner={c} stage={stage} rect={rect} setRect={setRect} />
              ))}
            </div>
          </>
        )}
      </div>
      {!boxes && (
        <div className="cap-review-row">
          <Text size="sm" color="secondary">{full ? '四隅をドラッグしてスライド部分だけに切り出せます' : '切り出す範囲を選びました'}</Text>
          {!full && <Button label="全体に戻す" size="sm" variant="secondary" onClick={() => setRect(FULL_CROP)} data-testid="crop-reset" />}
        </div>
      )}
      {boxes && <Text size="sm" color="secondary" textWrap="pretty">英語の上に日本語訳を重ねて表示しています。文字をタップすると選べます。</Text>}
      <div className="cap-review-row">
        <Button
          label={translating ? '英語を読み取り中' : boxes ? '切り出しに戻る' : '英語を読み取って訳す'}
          icon={iconEl('translate')}
          variant="secondary"
          isLoading={translating}
          onClick={() => (boxes ? setBoxes(null) : void translate())}
          data-testid="cap-review-translate"
        />
        {boxes && <Badge variant="neutral" label={`${boxes.length} 件`} />}
      </div>
      {translateError && <Text size="sm" color="accent" textWrap="pretty">{`読み取れませんでした: ${translateError}`}</Text>}
      {saveError && <Text size="sm" color="accent" textWrap="pretty" role="alert" data-testid="cap-review-error">{`保存できませんでした: ${saveError}`}</Text>}
      <div className="cap-review-actions">
        {onRetake && <Button label="撮り直す" icon={iconEl('aperture')} onClick={onRetake} isDisabled={saving} data-testid="cap-review-retake" />}
        <Button label="キャンセル" onClick={onCancel} isDisabled={saving} data-testid="cap-review-cancel" />
        <Button
          label={saving ? '保存中' : full ? 'このまま保存' : '切り出して保存'}
          variant="primary"
          icon={iconEl('check')}
          isLoading={saving}
          onClick={() => void save()}
          data-testid="cap-review-save"
        />
      </div>
    </div>
  );
}

/** clip-path for the dark mask outside the crop rectangle (evenodd: outer full rect minus the inner crop). */
function maskPath(r: CropRect): string {
  const L = r.left * 100, T = r.top * 100, R = (r.left + r.width) * 100, B = (r.top + r.height) * 100;
  return `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${L}% ${T}%, ${L}% ${B}%, ${R}% ${B}%, ${R}% ${T}%, ${L}% ${T}%)`;
}
