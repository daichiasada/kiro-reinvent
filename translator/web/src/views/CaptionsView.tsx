import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useEffect, useRef, useState } from 'react';
import { AppIcon, iconEl } from '../ui/icons';
import './talk.css';
import { useCamera, useSimCaptions, useTranscriber, useWakeLock } from '../lib/hooks';
import { logCaptions } from '../lib/oplog/captionsLog';
import type { CaptionLine } from '../lib/oplog/types';
import { StandbyPanel } from './StandbyPanel';

/**
 * Keynote / session mode: English speech → live Japanese subtitles,
 * overlaid on the rear camera so it feels like subtitles on the stage.
 */
export function CaptionsView() {
  const [mode, setMode] = useState<'subs' | 'standby'>('subs');
  const [camera, setCamera] = useState(true);
  const [size, setSize] = useState(26);
  const [history, setHistory] = useState(false);
  const [copied, setCopied] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const live = useSimCaptions({ max: 1000 });
  const t = useTranscriber(live.push, { autoRestart: true, stability: 'high' });
  const camError = useCamera(videoRef, camera);
  useWakeLock(t.state !== 'idle' && mode === 'subs');

  const visible = history ? live.items : live.items.slice(-3);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [visible]);

  const copy = async () => {
    const text = live.items.filter((u) => !u.partial).map((u) => `${u.original}\n${u.translated}`).join('\n\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const running = t.state === 'live' || t.state === 'connecting';

  // Operation log (timeline): one record per run, saved every 30 s and at the end. Counts finished lines even after クリア.
  const seen = useRef(new Map<string, CaptionLine>());
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  useEffect(() => {
    for (const u of live.items) if (!u.partial && u.original) seen.current.set(u.id, { at: seen.current.get(u.id)?.at ?? Date.now(), en: u.original, ja: u.translated });
  }, [live.items]);
  useEffect(() => {
    if (!running) return;
    seen.current = new Map();
    return logCaptions(() => ({ lines: [...seen.current.values()], ar: cameraRef.current }));
  }, [running]);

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
      <div className="captions has-mode">
        {modeBar}
        <StandbyPanel />
      </div>
    );
  }

  return (
    <div className="captions has-mode">
      {modeBar}
      {camera && <video ref={videoRef} className="bg-video" playsInline muted />}
      <div className="toolbar">
        <ToggleButton label="AR" icon={iconEl('camera')} isPressed={camera} onPressedChange={setCamera} data-testid="cap-ar" />
        <IconButton label="文字を小さく" icon={iconEl('textSmaller')} onClick={() => setSize((s) => Math.max(16, s - 4))} data-testid="cap-smaller" />
        <IconButton label="文字を大きく" icon={iconEl('textLarger')} onClick={() => setSize((s) => Math.min(48, s + 4))} data-testid="cap-larger" />
        <ToggleButton label="履歴" icon={iconEl('history')} isPressed={history} onPressedChange={setHistory} data-testid="cap-history" />
        <Button label={copied ? 'コピー済' : 'コピー'} icon={iconEl(copied ? 'check' : 'copy')} onClick={copy} isDisabled={!live.items.length} data-testid="cap-copy" />
      </div>
      {camError && camera && (
        <div className="floating-note"><Banner status="error" title="カメラを使えません" description={camError} collapsible={false} /></div>
      )}

      <div className={`subs ${history ? 'history' : ''}`} ref={listRef} style={{ fontSize: size }}>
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
        </span>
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
        <Button label="クリア" icon={iconEl('trash')} onClick={live.clear} isDisabled={!live.items.length} data-testid="cap-clear" />
      </div>
    </div>
  );
}
