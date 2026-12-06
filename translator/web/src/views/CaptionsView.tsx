import { ZoomImage } from '../ui/ZoomFrame';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useRef, useState } from 'react';
import { AppIcon, iconEl } from '../ui/icons';
import './talk.css';
import { useCameraZoom } from '../lib/zoom';
import { ZoomControl } from './ZoomControl';
import { isLandscapeNow, useCamera, useLandscape, useSimCaptions, useTranscriber, useWakeLock } from '../lib/hooks';
import { errorMessage } from '../lib/aws';
import { fileJpeg, frameJpeg, photoCaption, saveCaptionPhoto } from '../lib/captionPhoto';
import { PhotoCropper, RestoreOriginalButton } from './PhotoCropper';
import { logCaptions, type CaptionsLogHandle } from '../lib/oplog/captionsLog';
import { captionTextEnabled, oplogEnabled } from '../lib/oplog/settings';
import { MIN_CHARS, captionExcerpt } from '../lib/nextSessions';
import type { CaptionLine } from '../lib/oplog/types';
import { StandbyPanel } from './StandbyPanel';
import { CaptionsHistory } from './CaptionsHistory';

/**
 * Keynote / session mode: English speech → live Japanese subtitles,
 * overlaid on the rear camera so it feels like subtitles on the stage.
 */
export function CaptionsView() {
  const [mode, setMode] = useState<'subs' | 'standby'>('subs');
  // Issue #18: 字幕を横向き (90度) で表示。端末の向きが変わったときはそれに合わせ、ボタンで手動でも切り替えられる。
  // ボタンは次に端末の向きが変わるまで自動追従を止める (向きが変わらない限り上書きされない)。
  const [sideways, setSideways] = useState(isLandscapeNow);
  // Issue #27: 集中表示で端末が横向き (OS の横向き) のときは、自動の横向き表示 (字幕を90度回す) を使わず、右端の欄に出す。
  // 画面の向きボタンを手動で押した場合 (manual) だけ、集中表示でも回した表示にする。端末の向きが変わると manual は解除される。
  const [manual, setManual] = useState(false);
  const landscape = useLandscape((now) => { setSideways(now); setManual(false); });
  const [camera, setCamera] = useState(true);
  const [size, setSize] = useState(26);
  const [history, setHistory] = useState(false);
  // Issue #23: 集中表示。カメラと字幕だけを残し、メニュー (モード切替・ツールバー・フッター・下のタブ) を隠す。
  // 画面のどこをタップしても (または Esc / 右上の小さな終了ボタンで) 元に戻る。隠すだけで再マウントしないので、字幕の受信は止まらない。
  const [focus, setFocus] = useState(false);
  const [copied, setCopied] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const showToast = useToast();
  const [shots, setShots] = useState(0); // photos taken in this run
  const [flash, setFlash] = useState(false);
  const [saving, setSaving] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null); // preview of the last photo (success feedback; a toast would cover the button)
  const [saved, setSaved] = useState('');
  const [toast, setToast] = useState(''); // 集中表示中は撮影数バッジとサムネイルを隠すので、保存したことをここで短く知らせる
  const [crop, setCrop] = useState<{ id: string } | null>(null); // Issue #25: 撮った写真をあとからトリミングする画面 (撮影のたびには開かない)
  const [lastShot, setLastShot] = useState<{ id: string; rev: number } | null>(null); // id only: the crop screen reads the current picture from the store, never a copy held here
  const stick = useRef(true); // 集中表示の字幕欄: 一番下を見ているときだけ自動で追従する
  const [clearConfirm, setClearConfirm] = useState(false);
  const [past, setPast] = useState(false); // Issue #22: 過去の字幕
  const [nextRun, setNextRun] = useState<string | null>(null); // Issue #28: the run that just stopped, offered in the toast
  const [openRun, setOpenRun] = useState<{ id: string; next: boolean } | null>(null);

  const live = useSimCaptions({ max: 1000 });
  const t = useTranscriber(live.push, { autoRestart: true, stability: 'high' });
  const camError = useCamera(videoRef, camera);
  const rootRef = useRef<HTMLDivElement>(null);
  const zoom = useCameraZoom(videoRef, rootRef, camera);
  useWakeLock(t.state !== 'idle' && mode === 'subs');

  // 下のタブバーとページ見出しは App 側にあるため、html の属性経由で隠す。
  useEffect(() => {
    if (!focus) return;
    const root = document.documentElement;
    root.dataset.capFocus = '1';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocus(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      delete root.dataset.capFocus;
      window.removeEventListener('keydown', onKey);
    };
  }, [focus]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => { setToast(''); setNextRun(null); }, nextRun ? 10_000 : 4000);
    return () => clearTimeout(id);
  }, [toast, nextRun]);

  // Issue #25: 集中表示 (縦向き) では右側の細い欄に、チャットのように長めの履歴を出す。横向き表示では従来どおり。
  const rotated = sideways && !(focus && landscape && !manual);
  const column = focus && !rotated;
  const visible = history ? live.items : live.items.slice(column ? -30 : -3);
  useEffect(() => {
    if (column && !stick.current) return;
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [visible, column]);

  const copy = async () => {
    const text = live.items.filter((u) => !u.partial).map((u) => `${u.original}\n${u.translated}`).join('\n\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  useEffect(() => () => { if (thumb) URL.revokeObjectURL(thumb); }, [thumb]);
  const running = t.state === 'live' || t.state === 'connecting';

  // Operation log (timeline): one record per run, saved every 30 s and at the end. Counts finished lines even after クリア.
  const seen = useRef(new Map<string, CaptionLine>());
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  useEffect(() => {
    for (const u of live.items) if (!u.partial && u.original) seen.current.set(u.id, { at: seen.current.get(u.id)?.at ?? Date.now(), en: u.original, ja: u.translated });
  }, [live.items]);
  const photoIds = useRef<string[]>([]);
  const logRef = useRef<CaptionsLogHandle | null>(null);
  // Issue #30: kept after the run stops so the summary can still be saved with it.
  const lastRun = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (!running) return;
    seen.current = new Map();
    photoIds.current = [];
    setShots(0);
    setNextRun(null);
    const h = logCaptions(() => ({ lines: [...seen.current.values()], ar: cameraRef.current, photoIds: photoIds.current }));
    logRef.current = h;
    lastRun.current = { id: h.id, at: h.at };
    return () => {
      logRef.current = null;
      h();
      // Issue #28: after a run long enough to read, the toast offers 次のセッションを探す (opens 過去の字幕 at this run).
      // Same check as the 次に行くセッション screen, so the button is never offered for a run it would call too short.
      if (oplogEnabled() && captionTextEnabled() && captionExcerpt([...seen.current.values()]).chars >= MIN_CHARS) {
        setNextRun(h.id);
        setToast('字幕を保存しました');
      }
    };
  }, [running]);

  // Photo while the captions keep running. With the AR camera on, the picture is cut from the video already on screen,
  // so the mic and the subtitles are not touched. Without it, the system camera app opens (the page goes to the background).
  // Issue #25: the photo is saved as taken, with no review screen (Issue #1 asked for crop before saving; that is replaced).
  // Cropping (and the optional OCR translation) happens later: the 保存 toast's トリミング button, 過去の字幕, or the memo.
  const showThumb = (b: Blob) => setThumb((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(b); });
  const keep = async (cropped: Blob) => {
    const last = [...live.items].reverse().find((u) => !u.partial && u.original);
    const at = Date.now();
    const id = await saveCaptionPhoto(cropped, photoCaption(last?.translated, last?.original), at);
    const linked = !!logRef.current;
    if (linked) {
      photoIds.current = [...photoIds.current, id];
      setShots(photoIds.current.length);
      logRef.current?.flush();
    }
    setThumb((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(cropped);
    });
    setSaved(linked ? `写真を保存しました (${photoIds.current.length} 枚目)。この字幕の記録に付けました` : '写真をメモに保存しました');
    setNextRun(null);
    setToast(`写真を保存しました (${linked ? photoIds.current.length : 1} 枚目)`);
    setLastShot({ id, rev: 0 });
  };
  const shoot = async () => {
    if (saving || crop) return;
    setSaving(true);
    try {
      const blob = await frameJpeg(camera ? videoRef.current : null, zoom.digital);
      if (!blob) {
        fileRef.current?.click();
        return;
      }
      navigator.vibrate?.(30);
      setFlash(true);
      setTimeout(() => setFlash(false), 180);
      await keep(blob);
    } catch (err) {
      showToast({ body: `写真を保存できませんでした: ${errorMessage(err)}`, type: 'error', isAutoHide: true });
    } finally {
      setSaving(false);
    }
  };
  const onFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setSaving(true);
    try {
      await keep(await fileJpeg(f));
    } catch (err) {
      showToast({ body: `写真を保存できませんでした: ${errorMessage(err)}`, type: 'error', isAutoHide: true });
    } finally {
      setSaving(false);
    }
  };

  const switchMode = (m: 'subs' | 'standby') => {
    if (m === 'standby') t.stop();
    setMode(m);
  };
  const modeBar = (
    <div className={`cap-mode ${mode === 'standby' ? 'inline' : ''}`}>
      <SegmentedControl label="字幕の使い方" size="lg" layout="fill" value={mode} onChange={(v) => switchMode(v as 'subs' | 'standby')}>
        <SegmentedControlItem value="subs" label="字幕" icon={iconEl('captions', 16)} data-testid="cap-mode-subs" />
        <SegmentedControlItem value="standby" label="待ち受け" icon={iconEl('megaphone', 16)} data-testid="cap-mode-standby" />
      </SegmentedControl>
    </div>
  );
  if (mode === 'standby') {
    return (
      <div className="captions has-mode" ref={rootRef}>
        {modeBar}
        <StandbyPanel />
      </div>
    );
  }

  return (
    <div
      className={`captions has-mode ${rotated ? 'sideways' : ''} ${focus ? 'focus' : ''} ${column && landscape ? 'lscol' : ''}`}
      data-testid="cap-root"
    >
      {modeBar}
      {camera && <video ref={videoRef} className="bg-video" playsInline muted />}
      {camera && <ZoomControl z={zoom} className="cap" />}
      <div className="toolbar">
        <ToggleButton label="AR" icon={iconEl('camera')} isPressed={camera} onPressedChange={setCamera} data-testid="cap-ar" />
        <IconButton label="文字を小さく" icon={iconEl('textSmaller')} onClick={() => setSize((s) => Math.max(16, s - 4))} data-testid="cap-smaller" />
        <IconButton label="文字を大きく" icon={iconEl('textLarger')} onClick={() => setSize((s) => Math.min(48, s + 4))} data-testid="cap-larger" />
        <ToggleButton label="画面の向き" icon={iconEl('rotate')} isPressed={sideways} onPressedChange={(v) => { setSideways(v); setManual(true); }} data-testid="cap-rotate" />
        <ToggleButton label="集中表示" icon={iconEl('maximize')} isPressed={focus} onPressedChange={setFocus} data-testid="cap-focus" />
        <ToggleButton label="履歴" icon={iconEl('history')} isPressed={history} onPressedChange={setHistory} data-testid="cap-history" />
        <Button label={copied ? 'コピー済' : 'コピー'} icon={iconEl(copied ? 'check' : 'copy')} onClick={copy} isDisabled={!live.items.length} data-testid="cap-copy" />
      </div>
      {focus && (
        <div className="cap-focus-exit">
          <IconButton label="集中表示を終了" icon={iconEl('minimize')} variant="ghost" onClick={() => setFocus(false)} data-testid="cap-focus-exit" />
        </div>
      )}
      {camError && camera && (
        <div className="floating-note"><Banner status="error" title="カメラを使えません" description={camError} collapsible={false} /></div>
      )}

      <div
        className={`subs ${history ? 'history' : ''}`}
        ref={listRef}
        style={{ fontSize: column ? Math.round(size * 0.65) : size }}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        {visible.length === 0 && (
          <div className="empty-note">
            <Text textWrap="balance">下の再生ボタンを押すと、英語の講演を日本語字幕でリアルタイム表示します。</Text>
            <Text color="secondary" textWrap="balance">スマホを登壇者に向けると AR 字幕になります。</Text>
          </div>
        )}
        {visible.map((u) => (
          <div key={u.id} className={`sub-line ${u.partial ? 'partial' : ''}`}>
            <div className="ja">{u.translated || '…'}</div>
            <div className="en">{u.original}</div>
          </div>
        ))}
      </div>

      {toast && (
        <div className="cap-toast" role="status" data-testid="cap-toast">
          <span>{toast}</span>
          {nextRun && <Button label="次のセッションを探す" size="sm" variant="primary" icon={iconEl('sparkles', 16)} onClick={() => { setOpenRun({ id: nextRun, next: true }); setPast(true); setToast(''); setNextRun(null); }} data-testid="cap-toast-next" />}
          {!nextRun && lastShot && <Button label="トリミング" size="sm" variant="secondary" onClick={() => setCrop({ id: lastShot.id })} data-testid="cap-toast-crop" />}
          {!nextRun && lastShot && <RestoreOriginalButton id={lastShot.id} refresh={lastShot.rev} testId="cap-toast-restore" onRestored={(b) => { if (b) showThumb(b); setToast('元に戻しました'); setLastShot({ id: lastShot.id, rev: lastShot.rev + 1 }); }} />}
        </div>
      )}
      {flash && <div className="shutter-flash" aria-hidden="true" />}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        aria-label="写真を撮る"
        data-testid="cap-photo-file"
        onChange={(e) => {
          const files = e.target.files;
          void onFile(files);
          e.target.value = '';
        }}
      />
      {crop && (
        <div className="cap-review-overlay">
          <PhotoCropper id={crop.id} onDone={(blob) => {
            if (blob) {
              setLastShot({ id: crop.id, rev: (lastShot?.rev ?? 0) + 1 });
              showThumb(blob);
              setToast('トリミングしました'); // the toast offers 元に戻す for a few seconds
            }
            setCrop(null);
          }} />
        </div>
      )}
      <div className="captions-footer">
        <span className="status" data-state={t.state}>
          {t.state === 'live' ? (
            <Badge variant="error" label="LIVE" icon={<AppIcon name="mic" size={16} />} />
          ) : t.state === 'connecting' ? (
            <Badge variant="warning" label={t.error ? '再接続中' : '接続中'} icon={<Spinner size="sm" shade="inherit" />} />
          ) : t.state === 'error' ? (
            <Badge variant="error" label={t.error ?? 'エラー'} icon={<AppIcon name="warning" size={16} />} />
          ) : (
            <Badge variant="neutral" label="停止中" />
          )}
          <IconButton label="過去の字幕" icon={iconEl('clock')} variant="ghost" onClick={() => { setOpenRun(null); setPast(true); }} data-testid="cap-past" />
        </span>
        {/* Issue #3: kept away from 写真を撮る (it sat right next to it) and asks before clearing, since it wipes
            this screen's subtitle feed (撮った写真や字幕の記録は消えない, only what is currently shown here). */}
        <IconButton
          label="画面の字幕を消す"
          icon={iconEl('trash')}
          variant="ghost"
          isDisabled={!live.items.length}
          onClick={() => setClearConfirm(true)}
          data-testid="cap-clear"
        />
        <button
          className={`mic big ${running ? 'live' : ''}`}
          style={{ ['--level' as string]: t.level }}
          onClick={() => (running ? t.stop() : void t.start('en-US'))}
          aria-label={running ? '字幕を停止' : '字幕を開始'}
          aria-pressed={running}
          data-testid="cap-toggle"
        >
          <span className="mic-ring" />
          <span className="mic-icon"><AppIcon name={running ? 'stop' : 'play'} size={24} /></span>
        </button>
        <span className="cap-photo">
          {thumb && <span className="cap-thumb-box" data-testid="cap-photo-thumb"><ZoomImage className="cap-thumb" src={thumb} alt="撮った写真" /></span>}
          <span className="sr-only" role="status" data-testid="cap-photo-status">{saved}</span>
          <IconButton label={saving ? '写真を読み込み中' : '写真を撮る'} icon={iconEl('aperture', 24)} variant="secondary" isDisabled={saving || !!crop} onClick={() => void shoot()} data-testid="cap-photo" />
          {shots > 0 && <Badge variant="teal" label={String(shots)} data-testid="cap-photo-count" />}
        </span>
      </div>
      <CaptionsHistory isOpen={past} onOpenChange={(o) => { setPast(o); if (!o) setOpenRun(null); }} openRun={openRun} live={{ id: lastRun.current?.id ?? '', at: lastRun.current?.at ?? Date.now(), getLines: () => [...seen.current.values()] }} />
      <AlertDialog
        isOpen={clearConfirm}
        onOpenChange={setClearConfirm}
        title="画面の字幕を消しますか?"
        description="今この画面に出ている字幕だけを消します。撮った写真や、タイムラインに残る字幕の記録 (行数・本文) は消えません。"
        actionLabel="消す"
        cancelLabel="キャンセル"
        actionVariant="destructive"
        onAction={() => { live.clear(); setClearConfirm(false); }}
      />
    </div>
  );
}
