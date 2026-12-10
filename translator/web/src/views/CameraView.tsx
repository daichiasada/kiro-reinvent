import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppIcon, iconEl } from '../ui/icons';
import './talk.css';
import { errorMessage } from '../lib/aws';
import { hashEntryLater } from '../lib/photoHashStore';
import { ensureCurrentReport, newId, saveEntry } from '../lib/db';
import { recentCheckin } from '../lib/events';
import { useGeoShare } from '../lib/geoShare';
import { attachExplain, saveCamShot } from '../lib/history';
import { useCamera } from '../lib/hooks';
import { useCameraZoom } from '../lib/zoom';
import { toJpeg } from '../lib/image';
import { speak } from '../lib/tts';
import { venueAt, venueById } from '../lib/venues';
import { captureFrame, detectAndTranslate, explainImage, type Frame, type TextBox } from '../lib/vision';
import { ArLabels } from './ArLabels';
import { CamHistory } from './CamHistory';
import { ZoomControl } from './ZoomControl';

interface Detected {
  boxes: TextBox[];
  width: number;
  height: number;
}

/**
 * Point-and-translate. "LIVE" re-scans continuously and overlays Japanese on
 * top of the English it finds; the shutter freezes the frame for precise
 * reading; "AI 解説" asks a Bedrock vision model to explain the scene.
 */
export function CameraView() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const camError = useCamera(videoRef, true);
  const zoom = useCameraZoom(videoRef, stageRef, true);
  const digitalRef = useRef(1);
  digitalRef.current = zoom.digital;
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [live, setLive] = useState(true);
  const [frozen, setFrozen] = useState<Frame | null>(null);
  const [detected, setDetected] = useState<Detected | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TextBox | null>(null);
  const [sheet, setSheet] = useState<{ text: string; loading: boolean; failed?: boolean } | null>(null);
  const [question, setQuestion] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** History id of the frozen frame (shutter or AI 解説); LIVE frames never get one. */
  const shotRef = useRef<Promise<string | undefined> | null>(null);
  const geo = useGeoShare();
  const showToast = useToast();

  /** Venue name for the history, only while location sharing is on. */
  const venueName = () => {
    if (!geo.on) return undefined;
    const id = recentCheckin()?.venue ?? (geo.last ? venueAt(geo.last.lat, geo.last.lng)?.id : undefined);
    return venueById(id)?.name;
  };

  /** Saves a shutter / AI 解説 frame to the on-device camera history. */
  const saveShot = async (frame: Frame, boxes: TextBox[], explain?: { question: string; text: string }) => {
    try {
      const image = new Blob([frame.bytes as BlobPart], { type: 'image/jpeg' });
      const thumb = await toJpeg(image, 240, 0.7);
      const id = newId();
      const removed = await saveCamShot({ id, at: Date.now(), image, thumb, width: frame.width, height: frame.height, boxes, explain, venue: venueName() });
      if (removed) showToast({ body: `履歴の上限を超えたため、古い写真 ${removed} 枚を削除しました`, isAutoHide: true });
      return id;
    } catch (err) {
      showToast({ body: `履歴に保存できませんでした: ${errorMessage(err)}`, type: 'error', isAutoHide: true });
      return undefined;
    }
  };

  /** Saves the frozen photo (with its translations as caption) or the AI text to the current memo. */
  const saveToMemo = async (what: 'photo' | 'explain') => {
    try {
      const r = await ensureCurrentReport();
      if (what === 'photo' && frozen) {
        const caption = detected?.boxes.slice(0, 6).map((b) => b.translated).join(' / ');
        const pid = newId();
        await saveEntry({ id: pid, reportId: r.id, at: Date.now(), kind: 'photo', photo: new Blob([frozen.bytes as BlobPart], { type: 'image/jpeg' }), caption });
        void hashEntryLater(pid);
      } else if (what === 'explain' && sheet?.text) {
        await saveEntry({ id: newId(), reportId: r.id, at: Date.now(), kind: 'text', text: `[AI 解説] ${plain(sheet.text)}` });
      }
      showToast({ body: `「${r.title}」に保存しました`, isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
  };

  useLayoutEffect(() => {
    const el = stageRef.current!;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Continuous scan loop (one request in flight at a time).
  useEffect(() => {
    if (!live || frozen || historyOpen) return;
    let cancelled = false;
    void (async () => {
      while (!cancelled) {
        const v = videoRef.current;
        if (v && v.videoWidth > 0 && document.visibilityState === 'visible') {
          try {
            const frame = await captureFrame(v, 960, digitalRef.current);
            URL.revokeObjectURL(frame.url);
            const boxes = await detectAndTranslate(frame);
            if (!cancelled) {
              setDetected({ boxes, width: frame.width, height: frame.height });
              setError(null);
            }
          } catch (err) {
            if (!cancelled) setError(errorMessage(err));
            await sleep(2000);
          }
        }
        await sleep(700);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [live, frozen, historyOpen]);

  /** Resolves once the camera delivers frames, so early taps are not silently ignored. */
  const readyVideo = async (): Promise<HTMLVideoElement> => {
    for (let i = 0; i < 50; i++) {
      const v = videoRef.current;
      if (v && v.videoWidth > 0) return v;
      await sleep(100);
    }
    throw new Error('カメラの準備ができていません。カメラの使用を許可しているか確認してください。');
  };

  const freeze = async () => {
    setBusy(true);
    setSelected(null);
    try {
      const frame = await captureFrame(await readyVideo(), undefined, digitalRef.current);
      setFrozen(frame);
      setDetected(null);
      const found = detectAndTranslate(frame);
      // Set at once, so an AI 解説 started during detection attaches to this shot.
      shotRef.current = found.then((boxes) => saveShot(frame, boxes), () => undefined);
      const boxes = await found;
      setDetected({ boxes, width: frame.width, height: frame.height });
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resume = () => {
    if (frozen) URL.revokeObjectURL(frozen.url);
    abortRef.current?.abort();
    setFrozen(null);
    setDetected(null);
    setSelected(null);
    setSheet(null);
    shotRef.current = null;
  };

  const explain = async () => {
    abortRef.current?.abort();
    const ac = (abortRef.current = new AbortController());
    setSelected(null);
    setSheet({ text: '', loading: true }); // immediate feedback
    try {
      let frame = frozen;
      let found: Promise<TextBox[]> | undefined;
      if (!frame) {
        const f = (frame = await captureFrame(await readyVideo(), undefined, digitalRef.current));
        setFrozen(f);
        shotRef.current = null;
        found = detectAndTranslate(f)
          .then((boxes) => (setDetected({ boxes, width: f.width, height: f.height }), boxes))
          .catch(() => []);
      }
      let text = '';
      await explainImage(frame, question, (d) => { text += d; setSheet((s) => ({ text: (s?.text ?? '') + d, loading: true })); }, ac.signal);
      setSheet((s) => ({ text: s?.text ?? '', loading: false }));
      // Keep the explanation with the photo in the history (same shot as the shutter, if any).
      const explanation = { question: question.trim(), text: plain(text) };
      const id = !found && shotRef.current ? await shotRef.current : undefined;
      if (id) await attachExplain(id, explanation);
      else if (!ac.signal.aborted) {
        const f = frame;
        shotRef.current = (found ?? Promise.resolve(detected?.boxes ?? [])).then((boxes) => saveShot(f, boxes, explanation));
      }
    } catch (err) {
      if (!ac.signal.aborted) setSheet({ text: errorMessage(err), loading: false, failed: true });
    }
  };

  return (
    <div className="camera">
      <div className="stage" ref={stageRef}>
        <video ref={videoRef} className="bg-video" playsInline muted style={{ visibility: frozen ? 'hidden' : 'visible' }} />
        {frozen && <img className="bg-video" src={frozen.url} alt="" />}
        {detected && (
          <ArLabels boxes={detected.boxes} width={detected.width} height={detected.height} stage={stage} selectedId={selected?.id} onSelect={setSelected} />
        )}
        {(camError || error) && (
          <div className="floating-note"><Banner status="error" title="カメラまたは解析でエラーが起きました" description={camError ?? error} collapsible={false} /></div>
        )}
        {busy && <div className="scanning" />}
        {!frozen && <ZoomControl z={zoom} className="cam" />}
      </div>

      <div className="toolbar">
        {!frozen && (
          <ToggleButton
            label={live ? 'LIVE 翻訳' : 'LIVE 翻訳 OFF'}
            icon={iconEl('scan')}
            isPressed={live}
            onPressedChange={() => { setLive(!live); setDetected(null); }}
            data-testid="cam-live"
          />
        )}
        {frozen && <Button label="カメラに戻る" icon={iconEl('undo')} variant="primary" onClick={resume} data-testid="cam-resume" />}
        {frozen && <Button label="メモに保存" icon={iconEl('notebook')} onClick={() => saveToMemo('photo')} data-testid="cam-save-photo" />}
        {detected && <Badge variant="neutral" label={`${detected.boxes.length} 件`} />}
        {!frozen && (
          <span className="toolbar-end">
            <IconButton label="カメラの履歴" icon={iconEl('history')} onClick={() => { setSelected(null); setHistoryOpen(true); }} data-testid="cam-history-open" />
          </span>
        )}
      </div>

      <CamHistory isOpen={historyOpen} onOpenChange={setHistoryOpen} />

      {selected && !sheet && (
        <div className="pick-card" data-testid="cam-card">
          <Card padding={4} elevation="high">
            <div className="pick-body" onClick={() => setSelected(null)}>
              <div className="pick-head">
                <Text as="p" size="2xl" weight="bold" textWrap="pretty">{selected.translated}</Text>
                <span onClick={(e) => e.stopPropagation()}>
                  <IconButton label="閉じる" icon={iconEl('close')} size="sm" onClick={() => setSelected(null)} data-testid="cam-card-close" />
                </span>
              </div>
              <Text as="p" color="secondary" textWrap="pretty">{selected.text}</Text>
              <div className="row" onClick={(e) => e.stopPropagation()}>
                <Button label="英語を再生" icon={iconEl('volume')} onClick={() => speak(selected.text, 'en-US')} />
                <Button label="日本語を再生" icon={iconEl('volume')} onClick={() => speak(selected.translated, 'ja-JP')} />
              </div>
            </div>
          </Card>
        </div>
      )}

      <BottomSheet
        isOpen={!!sheet}
        onOpenChange={(o) => { if (!o) { abortRef.current?.abort(); setSheet(null); } }}
        label="AI 解説"
        height="capped"
      >
        {sheet && (
          <div className="sheet-col" data-testid="cam-sheet">
            <div className="sheet-head">
              <Heading level={3}><span className="with-icon"><AppIcon name="sparkles" size={20} color="accent" />AI 解説</span></Heading>
              <div className="row">
                {!sheet.loading && sheet.text && !sheet.failed && (
                  <Button label="保存" icon={iconEl('notebook')} onClick={() => saveToMemo('explain')} data-testid="cam-save-explain" />
                )}
              </div>
            </div>
            {sheet.failed ? (
              <Banner status="error" title="解説を作成できませんでした" description={sheet.text} collapsible={false} />
            ) : (
              <div className="sheet-body">
                {plain(sheet.text) || (
                  <span className="with-icon"><Spinner size="sm" />解析中…</span>
                )}
                {sheet.loading && sheet.text && <span className="caret" />}
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      <div className="camera-footer">
        <div className="footer-field">
          <TextInput label="質問" isLabelHidden width="100%" value={question} onChange={setQuestion} placeholder="質問 (例: おすすめは? 何の列?)" enterKeyHint="send" />
        </div>
        <Button label="AI 解説" icon={iconEl('sparkles')} variant="primary" onClick={explain} data-testid="cam-explain" />
        <button className="shutter" onClick={frozen ? resume : freeze} aria-label="シャッター" data-testid="cam-shutter">
          {frozen ? <AppIcon name="undo" size={24} /> : <span className="shutter-core" />}
        </button>
      </div>
    </div>
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Some models still emit Markdown; show it as plain text. */
const plain = (s: string) => s.replace(/\*\*/g, '').replace(/^#{1,6}\s*/gm, '');
