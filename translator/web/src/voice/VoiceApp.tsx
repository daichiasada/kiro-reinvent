import { ZoomImage } from '../ui/ZoomFrame';
import { Authenticator } from '@aws-amplify/ui-react';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, Stack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useWakeLock } from '../lib/hooks';
import { floorLabel } from '../lib/team';
import { speak } from '../lib/tts';
import { AppIcon, iconEl, type IconKey } from '../ui/icons';
import { STATE_TEXT, VoiceController, type Snapshot } from './controller';
import { disableHeadset, enableHeadset, headsetPref, resumeLoop, setHeadsetPref } from './mediaSession';
import type { SpeedMode } from '../sim/segmenter';
import './voice.css';

const SPEED_HINT: Record<SpeedMode, string> = {
  fast: '訳が早く出ます。誤訳が増えることがあります',
  balanced: '速さと正確さのバランスをとります',
  accurate: '文の区切りまで待って訳します。遅れが大きくなります',
};

/** Sign-in header for re:Voice. Same account as re:Translate, so most users never see it. */
function VoiceAuthHeader() {
  return (
    <Stack gap={2} align="center" paddingBlock={6} paddingInline={4}>
      <AppIcon name="mic" size={24} />
      <Heading level={1} weight="semibold">re:Voice</Heading>
      <Text color="secondary" justify="center" textWrap="balance">re:Translate と同じアカウントでサインインします</Text>
    </Stack>
  );
}

const voiceAuthComponents = { Header: VoiceAuthHeader };

export function VoiceApp() {
  return (
    <Authenticator hideSignUp components={voiceAuthComponents}>
      {({ user }) => <VoiceScreen account={user?.signInDetails?.loginId} />}
    </Authenticator>
  );
}

const EXAMPLES: { icon: IconKey; phrase: string; what: string }[] = [
  { icon: 'calendar', phrase: '次のセッションは?', what: '参加予定の次のセッションを読み上げます' },
  { icon: 'map', phrase: 'ベネチアンの2階の地図', what: 'フロア図をこの画面に出します' },
  { icon: 'translate', phrase: '翻訳を始めて', what: '英語を日本語にしてイヤホンで読み上げます。返事はボタンを押して日本語で話すと、英文と読み方を画面に出します' },
  { icon: 'notebook', phrase: 'メモ、明日9時にウィンで集合', what: 'メモタブの現在のメモに保存します' },
  { icon: 'users', phrase: '同僚はどこ?', what: '位置を共有している同僚の場所を読み上げます (30 日間以内)' },
  { icon: 'camera', phrase: 'これ何?カメラで見て', what: '背面カメラで撮って説明します。カメラの履歴にも残ります' },
  { icon: 'trash', phrase: 'さっきのメモ消して', what: '「はい」と答えたときだけ削除します' },
  { icon: 'signOut', phrase: 'サインアウトして', what: '「はい」と答えたときだけサインアウトします' },
];

function useController() {
  const ref = useRef<VoiceController | null>(null);
  ref.current ??= new VoiceController();
  const c = ref.current;
  const snap = useSyncExternalStore((fn) => c.subscribe(fn), () => c.snapshot);
  useEffect(() => () => {
    c.cancel();
    c.translator.stop();
  }, [c]);
  return [c, snap] as const;
}

function statusText(s: Snapshot): string {
  if (s.translate.active) return s.translate.replying ? '聞き取り中 (返事を日本語で)' : '聞き取り中 (翻訳モード)';
  if (s.state === 'error') return `エラー: ${s.error ?? ''}`;
  return STATE_TEXT[s.state];
}

/** The line under the button when nothing has been heard yet; it must match what the app is doing. */
function hintText(s: Snapshot): string {
  if (s.translate.active) return '英語を聞き取っています';
  if (s.state === 'listening') return '日本語で話してください';
  if (s.state === 'confirm') return '「はい」か「いいえ」で答えてください';
  return 'ボタンを押して日本語で話してください';
}

function VoiceScreen({ account }: { account?: string }) {
  const [c, s] = useController();
  const [helpOpen, setHelpOpen] = useState(false);
  const [headset, setHeadset] = useState(headsetPref);
  const [needsTap, setNeedsTap] = useState(false);
  const active = s.state !== 'idle' && s.state !== 'error';
  useWakeLock(active || s.translate.active);

  // Headset buttons: handlers while the switch is on. The silent loop needs a tap to start after a reload.
  useEffect(() => {
    if (!headset) return;
    void enableHeadset((a) => c.headset(a)).then((ok) => setNeedsTap(!ok));
    c.syncSession(); // metadata and playbackState (paused = a press reads as play) right away, not at the first command
    return () => disableHeadset();
  }, [headset, c]);
  useEffect(() => {
    if (!needsTap) return;
    const onTap = () => void resumeLoop().then((ok) => ok && setNeedsTap(false));
    window.addEventListener('pointerdown', onTap);
    return () => window.removeEventListener('pointerdown', onTap);
  }, [needsTap]);

  const listening = s.state === 'listening' || s.state === 'confirm' || s.translate.active;
  const micLabel = listening ? '聞き取り中 (タップで止める)' : active ? '処理中 (タップで止める)' : 'タップして話す';

  return (
    <Layout
      height="auto"
      contentWidth={640}
      padding={4}
      header={
        <LayoutHeader>
          <HStack gap={2} vAlign="center" justify="between">
            <HStack gap={2} vAlign="center">
              <AppIcon name="mic" size={24} color="accent" />
              <Heading level={1} weight="semibold">re:Voice</Heading>
            </HStack>
            <HStack gap={1} vAlign="center">
              <IconButton label="使い方と話し方の例" icon={iconEl('info')} variant="ghost" onClick={() => setHelpOpen(true)} data-testid="voice-help-open" />
              <Link href="/" size="sm" data-testid="voice-main-link">re:Translate を開く</Link>
            </HStack>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent role="main" isScrollable={false}>
          <VStack gap={4} data-testid="voice-root">
            <Text as="p" role="status" aria-live="polite" size="lg" weight="semibold" justify="center" data-testid="voice-state" data-state={s.translate.active ? 'listening' : s.state}>
              {statusText(s)}
            </Text>

            <button
              type="button"
              className="voice-mic"
              data-testid="voice-mic"
              data-state={s.translate.active ? 'listening' : s.state}
              aria-label={micLabel}
              aria-pressed={listening}
              onClick={() => c.primary()}
            >
              <AppIcon name={listening ? 'stop' : s.state === 'thinking' ? 'sparkles' : s.state === 'speaking' ? 'volume' : 'mic'} size={24} />
            </button>
            <Text color="secondary" justify="center" textWrap="balance" data-testid="voice-partial">
              {s.partial || hintText(s)}
            </Text>

            <Switch
              label="イヤホンのボタンを使う"
              description={needsTap ? '画面を一度タップすると有効になります' : 'ボタン 1 回で話す / 止める。翻訳中は 1 回で返事、2 回で翻訳終了'}
              labelIcon={iconEl('headphones')}
              value={headset}
              onChange={(on) => {
                setHeadsetPref(on);
                setHeadset(on);
              }}
              data-testid="voice-headset"
            />

            {s.state === 'error' && s.error && (
              <Banner status="error" title="うまくいきませんでした" description={s.error} collapsible={false} />
            )}

            {s.translate.active && <TranslatePanel c={c} s={s} />}
            {s.floor && <FloorPanel s={s} onClose={() => c.dismiss('floor')} />}
            {s.camera && <CameraPanel s={s} onClose={() => c.dismiss('camera')} />}

            <VStack gap={2}>
              <Heading level={2} weight="semibold">履歴</Heading>
              {s.turns.length === 0 && (
                <Text color="secondary">まだありません。聞き取った文と実行した操作がここに並びます (この画面を閉じると消えます)。</Text>
              )}
              <List hasDividers data-testid="voice-log">
                {s.turns.map((t) => (
                  <ListItem
                    key={t.id}
                    data-testid="voice-turn"
                    label={t.heard}
                    description={
                      <VStack gap={0.5}>
                        <Text size="sm" color="accent" weight="medium">{t.action}</Text>
                        {t.reply && <Text size="sm" color="secondary">{t.reply}</Text>}
                      </VStack>
                    }
                  />
                ))}
              </List>
            </VStack>
            <Text size="xsm" color="secondary" justify="center" data-testid="voice-account">{account}</Text>
          </VStack>
          <HelpSheet isOpen={helpOpen} onOpenChange={setHelpOpen} />
        </LayoutContent>
      }
    />
  );
}

function TranslatePanel({ c, s }: { c: VoiceController; s: Snapshot }) {
  const t = s.translate;
  const lines = t.lines.slice(-6);
  const reply = t.replies.at(-1);
  return (
    <Card padding={4} data-testid="voice-translate">
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" justify="between">
          <Heading level={2} weight="semibold">翻訳モード</Heading>
          <Link href="/?tab=conv" size="sm">会話タブで開く</Link>
        </HStack>
        {lines.length === 0 ? (
          <Text color="secondary">相手の英語を待っています。日本語訳をイヤホンで読み上げます。</Text>
        ) : (
          <List density="compact" data-testid="voice-translate-lines">
            {lines.map((l) =>
              l.echo ? (
                <ListItem
                  key={l.id}
                  data-testid="voice-echo-line"
                  label={<Text color="secondary">{l.en}</Text>}
                  description={<Text size="sm" color="secondary">返事の読み上げと判断 (訳さず、履歴にも残しません)</Text>}
                />
              ) : (
                <ListItem key={l.id} label={l.ja || '…'} description={<Text size="sm" color="secondary">{l.en}</Text>} />
              ),
            )}
          </List>
        )}

        {/* The user's own reply: English to read aloud, with a katakana reading. */}
        {(reply || t.replying) && (
          <Card variant="muted" padding={3} data-testid="voice-reply">
            {t.replying ? (
              <VStack gap={1}>
                <Text size="sm" color="secondary">返事を日本語で話してください</Text>
                <Text size="lg">{t.replyPartial || '…'}</Text>
              </VStack>
            ) : reply && (
              <VStack gap={2}>
                <Text size="sm" color="secondary">{reply.ja}</Text>
                <Text size="2xl" weight="semibold" data-testid="voice-reply-en">{reply.en}</Text>
                {reply.kana === undefined ? (
                  <Spinner size="sm" label="読み方を作成中" />
                ) : (
                  reply.kana && <Text size="lg" color="accent" data-testid="voice-reply-kana">{reply.kana}</Text>
                )}
                <Button label="発音を聞く" icon={iconEl('volume')} size="sm" onClick={() => speak(reply.en, 'en-US')} data-testid="voice-reply-play" />
              </VStack>
            )}
          </Card>
        )}

        {t.error && <Banner status="warning" title="音声認識をやり直しています" description={t.error} collapsible={false} />}
        <VStack gap={1}>
          <SegmentedControl label="通訳の速さ" size="lg" layout="fill" value={t.speed} onChange={(v) => c.translator.setSpeed(v as SpeedMode)} data-testid="voice-speed">
            <SegmentedControlItem value="fast" label="速さ優先" icon={iconEl('zap', 16)} data-testid="voice-speed-fast" />
            <SegmentedControlItem value="balanced" label="バランス" data-testid="voice-speed-balanced" />
            <SegmentedControlItem value="accurate" label="正確さ優先" data-testid="voice-speed-accurate" />
          </SegmentedControl>
          <Text size="sm" color="secondary" data-testid="voice-speed-hint">{SPEED_HINT[t.speed]}</Text>
          <Text size="sm" color="secondary">費用の目安: 約 280 円/時間 (2 時間で約 560 円)</Text>
        </VStack>
        <Switch
          label="イヤホン使用中"
          description={t.earphone ? '日本語を読み上げている間も英語を聞き取ります' : '読み上げ中は聞き取りを止めます (スピーカーの声を拾わないため)'}
          labelIcon={iconEl('headphones', 16)}
          value={t.earphone}
          onChange={(on) => c.translator.setEarphone(on)}
          data-testid="voice-earphone"
        />
        <HStack gap={2} wrap="wrap">
          <Button
            label={t.replying ? '返事をやめる' : '返事を話す (日本語)'}
            icon={iconEl(t.replying ? 'close' : 'mic')}
            variant="primary"
            onClick={() => void c.translator.reply()}
            data-testid="voice-reply-start"
          />
          <Button label="翻訳を止める" icon={iconEl('stop')} onClick={() => c.translator.stop()} data-testid="voice-translate-stop" />
        </HStack>
      </VStack>
    </Card>
  );
}

function FloorPanel({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const f = s.floor!;
  const title = f.map ? `${f.venueName} ${f.map.level === undefined ? f.map.name : floorLabel(f.map.level)}` : `${f.venueName} のフロア図`;
  return (
    <Card padding={3} data-testid="voice-floor">
      <VStack gap={2}>
        <HStack gap={2} vAlign="center" justify="between">
          <Heading level={2} weight="semibold">{title}</Heading>
          <IconButton label="フロア図を閉じる" icon={iconEl('close')} variant="ghost" onClick={onClose} />
        </HStack>
        {f.url ? <ZoomImage className="voice-media" src={f.url} alt={`${title} のフロア図`} /> : <Text color="secondary">表示できるフロア図がありません。</Text>}
        <Button label="位置タブで開く" icon={iconEl('external')} href={f.link} data-testid="voice-floor-open" />
      </VStack>
    </Card>
  );
}

function CameraPanel({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const cam = s.camera!;
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.srcObject = cam.stream ?? null;
    if (cam.stream) void v.play().catch(() => undefined);
  }, [cam.stream]);
  return (
    <Card padding={3} data-testid="voice-camera">
      <VStack gap={2}>
        <HStack gap={2} vAlign="center" justify="between">
          <Heading level={2} weight="semibold">カメラ: {cam.question}</Heading>
          <IconButton label="カメラの結果を閉じる" icon={iconEl('close')} variant="ghost" onClick={onClose} />
        </HStack>
        {cam.stream && <video ref={videoRef} className="voice-media" muted playsInline aria-label="カメラの映像" />}
        {cam.image && <span data-testid="voice-camera-shot"><ZoomImage className="voice-thumb" src={cam.image} alt="撮影した写真" /></span>}
        {cam.text ? <Text textWrap="pretty">{cam.text}</Text> : <Spinner size="sm" label={cam.image ? '説明を作成中' : '撮影中'} />}
      </VStack>
    </Card>
  );
}

function HelpSheet({ isOpen, onOpenChange }: { isOpen: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="re:Voice の使い方" padding={4}>
      <VStack gap={3} data-testid="voice-help">
        <Heading level={2} weight="semibold">話し方の例</Heading>
        <Text color="secondary" textWrap="pretty">大きなボタン (またはイヤホンのボタン) を押して、音が鳴ったら話してください。画面は点けたままにしてください。</Text>
        <List density="spacious">
          {EXAMPLES.map((e) => (
            <ListItem key={e.phrase} label={`「${e.phrase}」`} description={<Text size="sm" color="secondary">{e.what}</Text>} startContent={iconEl(e.icon, 24)} />
          ))}
        </List>
      </VStack>
    </BottomSheet>
  );
}
