import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState } from 'react';
import { StandbyController, type DetectionInfo, type StandbyView } from '../announce/controller';
import { CAP_CHOICES, loadSettings, saveSettings, type StandbySettings } from '../announce/settings';
import type { SensitivityId } from '../announce/vad';
import { useSimCaptions, useWakeLock, type Utterance } from '../lib/hooks';
import { finishAnnounceLog, startAnnounceLog } from '../lib/oplog/announceLog';
import type { CaptionLine } from '../lib/oplog/types';
import { AppIcon } from '../ui/icons';

const STATE_LABEL: Record<StandbyView['state'], string> = {
  idle: '停止中', starting: '準備中', waiting: '待ち受け中', listening: '聞き取り中', capped: '上限に達しました', error: 'エラー',
};
const TRANSLATE_WAIT_MS = 6000;

interface Detection { opId: string; at: number; ids: Set<string> }

/**
 * アナウンス待ち受け: the microphone stays open on this phone, a lightweight detector listens, and only when
 * speech lasts does Transcribe start (with the last 3 seconds sent first). See ANNOUNCE_DESIGN.md.
 */
export function StandbyPanel({ onActiveChange }: { onActiveChange?: (active: boolean) => void }) {
  const [settings, setSettings] = useState<StandbySettings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [view, setView] = useState<StandbyView>({ state: 'idle', detections: 0, usedSec: 0, capSec: settings.capMin * 60, level: 0, db: -100, floorDb: -100 });
  const ctl = useRef<StandbyController | null>(null);
  const live = useSimCaptions({ max: 200, speak: settings.speakJa, onSpeakingChange: (s) => ctl.current?.setSpeaking(s) });
  const pushRef = useRef(live.push);
  pushRef.current = live.push;
  const itemsRef = useRef<Utterance[]>([]);
  itemsRef.current = live.items;
  const current = useRef<Detection | null>(null);
  const pending = useRef(new Set<() => void>());

  const finalize = (det: Detection, info: DetectionInfo) => {
    const lines: CaptionLine[] = itemsRef.current
      .filter((u) => det.ids.has(u.id) && !u.partial && u.original)
      .map((u) => ({ at: det.at, en: u.original, ja: u.translated }));
    finishAnnounceLog(det.opId, det.at, lines, {
      durationSec: Math.round((Date.now() - det.at) / 100) / 10,
      audioSec: info.audioSec,
      spoken: settingsRef.current.speakJa,
      reason: info.reason,
      sensitivity: settingsRef.current.sensitivity,
    });
  };

  if (!ctl.current) {
    ctl.current = new StandbyController(
      {
        onView: setView,
        onTranscript: (e) => {
          current.current?.ids.add(e.id);
          pushRef.current(e);
        },
        onOpen: (at) => {
          current.current = { opId: startAnnounceLog(at), at, ids: new Set() };
          try { navigator.vibrate?.([200, 100, 200]); } catch { /* not supported or not allowed */ }
        },
        onClose: (info) => {
          const det = current.current;
          current.current = null;
          if (!det) return;
          // The Japanese of the last lines arrives a moment after the English: wait for it before writing.
          let done = false;
          const run = () => { if (done) return; done = true; clearTimeout(timer); pending.current.delete(run); finalize(det, info); };
          const timer = setTimeout(run, TRANSLATE_WAIT_MS);
          pending.current.add(run);
        },
      },
      () => settingsRef.current,
    );
  }

  useEffect(() => { ctl.current?.applySettings(); }, [settings]);
  useEffect(() => {
    const c = ctl.current;
    return () => {
      c?.stop();
      pending.current.forEach((f) => f());
    };
  }, []);

  const active = view.state !== 'idle' && view.state !== 'error';
  useWakeLock(active);
  useEffect(() => onActiveChange?.(active), [active, onActiveChange]);

  const change = (p: Partial<StandbySettings>) => {
    const next = { ...settings, ...p };
    setSettings(next);
    saveSettings(next);
  };
  const toggle = () => (active ? ctl.current?.stop() : void ctl.current?.start());
  const mins = (sec: number) => `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒`;
  const lines = live.items.slice(-6);

  return (
    <div className="standby" data-testid="standby-panel">
      <div className="standby-body">
        <Banner
          status="warning"
          title="画面を消したり、アプリを裏に回したりすると止まる可能性があります"
          description="Android の Chrome は、画面オフやバックグラウンドでマイクを止めることが多いです (確実ではありません)。待ち受け中は画面を点けたままにし、電源につないでおくと安心です。止まったときは、この画面に戻って開始し直してください。"
          container="section"
          collapsible={false}
          data-testid="standby-limit"
        />
        <div className="standby-status" data-testid="standby-status">
          <span data-testid="standby-state" data-state={view.state}>
            {view.state === 'listening' ? (
              <Badge variant="error" label={STATE_LABEL.listening} icon={<AppIcon name="mic" size={16} />} />
            ) : view.state === 'starting' ? (
              <Badge variant="warning" label={STATE_LABEL.starting} icon={<Spinner size="sm" shade="inherit" />} />
            ) : view.state === 'capped' ? (
              <Badge variant="warning" label={STATE_LABEL.capped} icon={<AppIcon name="warning" size={16} />} />
            ) : view.state === 'waiting' ? (
              <Badge variant="success" label={STATE_LABEL.waiting} icon={<AppIcon name="megaphone" size={16} />} />
            ) : view.state === 'error' ? (
              <Badge variant="error" label={STATE_LABEL.error} icon={<AppIcon name="warning" size={16} />} />
            ) : (
              <Badge variant="neutral" label={STATE_LABEL.idle} />
            )}
          </span>
          <Text hasTabularNumbers data-testid="standby-count">{`検出 ${view.detections} 回`}</Text>
          <Text size="sm" color="secondary" hasTabularNumbers data-testid="standby-level">{active ? `音量 ${view.db} dB / 周りの基準 ${view.floorDb} dB` : '音量 - / 周りの基準 -'}</Text>
          <Text color="secondary" hasTabularNumbers data-testid="standby-used">{`この 1 時間の文字起こし ${mins(view.usedSec)} / 上限 ${mins(view.capSec)}`}</Text>
        </div>
        {view.state === 'error' && view.error && <Banner status="error" title="待ち受けを続けられません" description={view.error} container="section" collapsible={false} data-testid="standby-error" />}
        {view.state === 'capped' && (
          <Banner status="warning" title="1 時間の上限に達しました" description="古い分が 1 時間たつと自動で再開します。上限は下の設定で変えられます。" container="section" collapsible={false} data-testid="standby-capped" />
        )}

        <div className="standby-lines" data-testid="standby-lines">
          {lines.length === 0 ? (
            <Text color="secondary" textWrap="balance">{active ? 'アナウンスが始まると、ここに英語と日本語が出ます。' : '開始すると、アナウンスを自動で聞き取って日本語にします。ボタンを押す必要はありません。'}</Text>
          ) : (
            lines.map((u) => (
              <div key={u.id} className={`sub-line ${u.partial ? 'partial' : ''}`}>
                <div className="ja">{u.translated || '…'}</div>
                <div className="en">{u.original}</div>
              </div>
            ))
          )}
        </div>

        <div className="standby-settings">
          <Text weight="semibold">感度</Text>
          <SegmentedControl label="感度" size="lg" layout="fill" value={settings.sensitivity} onChange={(v) => change({ sensitivity: v as SensitivityId })} data-testid="standby-sens">
            <SegmentedControlItem value="low" label="低" data-testid="standby-sens-low" />
            <SegmentedControlItem value="medium" label="中" data-testid="standby-sens-medium" />
            <SegmentedControlItem value="high" label="高" data-testid="standby-sens-high" />
          </SegmentedControl>
          <Text size="sm" color="secondary" textWrap="pretty">低は大きな放送だけ、高は小さな声でも開きます。人の声が多い場所で高にすると、雑談で何度も開きます。</Text>
          <Text weight="semibold">1 時間あたりの上限</Text>
          <SegmentedControl label="1 時間あたりの文字起こし上限" size="lg" layout="fill" value={String(settings.capMin)} onChange={(v) => change({ capMin: Number(v) })} data-testid="standby-cap">
            {CAP_CHOICES.map((m) => <SegmentedControlItem key={m} value={String(m)} label={`${m} 分`} data-testid={`standby-cap-${m}`} />)}
          </SegmentedControl>
          <div className="switch-row">
            <Switch label="日本語を声で読み上げる" description="イヤホン向け。オフでも字幕は出ます。" value={settings.speakJa} onChange={(v) => change({ speakJa: v })} data-testid="standby-speak" />
          </div>
          <div className="switch-row">
            <Switch label="イヤホンを使っている" description="オフのときは、日本語の読み上げ中だけマイクを止めます (英語の続きを聞き逃すことがあります)。" value={settings.earphone} onChange={(v) => change({ earphone: v })} data-testid="standby-earphone" />
          </div>
        </div>
      </div>

      <div className="captions-footer">
        <span className="status" data-state={view.state}>
          <Text size="sm" color="secondary" textWrap="balance">{active ? '放送のときだけ送信' : '停止中'}</Text>
        </span>
        <button
          className={`mic big ${active ? 'live' : ''}`}
          style={{ ['--level' as string]: view.level }}
          onClick={toggle}
          aria-label={active ? '待ち受けを停止' : '待ち受けを開始'}
          aria-pressed={active}
          data-testid="standby-toggle"
        >
          <span className="mic-ring" />
          <span className="mic-icon"><AppIcon name={active ? 'stop' : 'play'} size={24} /></span>
        </button>
        <span className="standby-end">
          <Text size="sm" color="secondary" hasTabularNumbers>{`検出 ${view.detections} 回`}</Text>
        </span>
      </div>
    </div>
  );
}
