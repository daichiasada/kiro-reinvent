import { ZoomFrame } from '../ui/ZoomFrame';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { Thumbnail } from '@astryxdesign/core/Thumbnail';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { hashEntryLater } from '../lib/photoHashStore';
import { ensureCurrentReport, newId, saveEntry } from '../lib/db';
import { CAM_MAX_SHOTS, deleteCamShot, getCamShot, listCamShots, when, type CamShot } from '../lib/history';
import { speak, stopSpeaking } from '../lib/tts';
import type { TextBox } from '../lib/vision';
import { AppIcon, iconEl } from '../ui/icons';
import { ArLabels } from './ArLabels';

/** カメラ history: saved shots (shutter / AI 解説 only), reopened with their AR labels. */
export function CamHistory({ isOpen, onOpenChange }: { isOpen: boolean; onOpenChange: (o: boolean) => void }) {
  const [shots, setShots] = useState<CamShot[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setOpenId(null);
    void listCamShots().then(setShots);
  }, [isOpen]);

  const close = (o: boolean) => {
    if (!o) stopSpeaking();
    onOpenChange(o);
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={close} label="カメラの履歴" height="tall">
      {openId ? (
        <ShotDetail
          id={openId}
          onBack={() => setOpenId(null)}
          onDeleted={(id) => { setOpenId(null); setShots((s) => s?.filter((x) => x.id !== id) ?? null); }}
        />
      ) : (
        <ShotList shots={shots} onOpen={setOpenId} />
      )}
    </BottomSheet>
  );
}

function ShotList({ shots, onOpen }: { shots: CamShot[] | null; onOpen: (id: string) => void }) {
  const thumbs = useMemo(() => shots?.map((s) => s.thumb), [shots]);
  const urls = useObjectUrls(thumbs);
  return (
    <div className="sheet-col" data-testid="cam-history">
      <Heading level={3}><span className="with-icon"><AppIcon name="history" size={20} color="accent" />カメラの履歴</span></Heading>
      <span className="with-icon note-lock">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">
          シャッターと AI 解説の写真だけを、このスマホの中に保存します (最新 {CAM_MAX_SHOTS} 枚まで)。LIVE 翻訳の映像は保存しません。
        </Text>
      </span>
      {!shots && <Spinner label="読み込み中" />}
      {shots?.length === 0 && (
        <div className="empty-note" data-testid="cam-history-empty"><Text color="secondary">保存された写真はまだありません。</Text></div>
      )}
      {!!shots?.length && (
        <List hasDividers aria-label="保存した写真">
          {shots.map((s, i) => (
            <ListItem
              key={s.id}
              label={s.boxes[0]?.translated ?? (s.explain ? 'AI 解説' : '文字なし')}
              description={[when(s.at), s.venue, `${s.boxes.length} 行`, s.explain && 'AI 解説あり'].filter(Boolean).join(' ・ ')}
              startContent={urls[i] ? <Thumbnail src={urls[i]} alt="" label="写真" /> : undefined}
              onClick={() => onOpen(s.id)}
              data-testid="cam-shot"
            />
          ))}
        </List>
      )}
    </div>
  );
}

function ShotDetail({ id, onBack, onDeleted }: { id: string; onBack: () => void; onDeleted: (id: string) => void }) {
  const [shot, setShot] = useState<CamShot | null>(null);
  const [selected, setSelected] = useState<TextBox | null>(null);
  const [confirm, setConfirm] = useState(false);
  const showToast = useToast();
  useEffect(() => void getCamShot(id).then((s) => setShot(s ?? null)), [id]);
  const images = useMemo(() => (shot ? [shot.image] : undefined), [shot]);
  const [url] = useObjectUrls(images);

  const toMemo = async () => {
    if (!shot) return;
    try {
      const r = await ensureCurrentReport();
      const caption = shot.boxes.slice(0, 6).map((b) => b.translated).join(' / ');
      const pid = newId();
      await saveEntry({ id: pid, reportId: r.id, at: Date.now(), kind: 'photo', photo: shot.image, caption });
      void hashEntryLater(pid);
      if (shot.explain) await saveEntry({ id: newId(), reportId: r.id, at: Date.now(), kind: 'text', text: `[AI 解説] ${shot.explain.text}` });
      showToast({ body: `「${r.title}」に保存しました`, isAutoHide: true });
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
  };

  const readAloud = () => {
    if (!shot) return;
    stopSpeaking();
    speak(shot.explain?.text ?? shot.boxes.map((b) => b.translated).join('。'), 'ja-JP');
  };

  const remove = async () => {
    setConfirm(false);
    await deleteCamShot(id);
    showToast({ body: '写真を履歴から削除しました', isAutoHide: true });
    onDeleted(id);
  };

  return (
    <div className="sheet-col" data-testid="cam-shot-detail">
      <div className="sheet-head">
        <span className="with-icon">
          <IconButton label="一覧に戻る" icon={iconEl('back')} onClick={onBack} data-testid="cam-history-back" />
          <Heading level={3}>{shot ? when(shot.at) : '読み込み中'}</Heading>
        </span>
      </div>
      {shot && url && (
        <ShotStage shot={shot} url={url} selected={selected} onSelect={setSelected} />
      )}
      {shot?.venue && <span className="with-icon"><AppIcon name="pin" size={16} /><Text size="sm" color="secondary">{shot.venue}</Text></span>}
      {shot && (
        <div className="sheet-actions">
          <Button label="読み上げ" icon={iconEl('volume')} onClick={readAloud} isDisabled={!shot.boxes.length && !shot.explain} data-testid="cam-shot-speak" />
          <Button label="メモに送る" icon={iconEl('notebook')} onClick={toMemo} data-testid="cam-shot-memo" />
          <Button label="削除" icon={iconEl('trash')} variant="destructive" onClick={() => setConfirm(true)} data-testid="cam-shot-delete" />
        </div>
      )}
      {selected && (
        <Card padding={3}>
          <div className="pick-body" data-testid="cam-shot-line">
            <Text as="p" size="lg" weight="bold" textWrap="pretty">{selected.translated}</Text>
            <Text as="p" color="secondary" textWrap="pretty">{selected.text}</Text>
            <div className="row">
              <Button label="英語を再生" icon={iconEl('volume')} onClick={() => speak(selected.text, 'en-US')} />
              <Button label="日本語を再生" icon={iconEl('volume')} onClick={() => speak(selected.translated, 'ja-JP')} />
            </div>
          </div>
        </Card>
      )}
      {shot?.explain && (
        <>
          <Heading level={4}><span className="with-icon"><AppIcon name="sparkles" size={16} color="accent" />AI 解説</span></Heading>
          {shot.explain.question && <Text size="sm" color="secondary">質問: {shot.explain.question}</Text>}
          <div className="sheet-body" data-testid="cam-shot-explain">{shot.explain.text}</div>
        </>
      )}
      <AlertDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title="この写真を削除しますか?"
        description="履歴から写真と翻訳、AI 解説を削除します。メモに送った写真は残ります。"
        actionLabel="削除"
        cancelLabel="キャンセル"
        onAction={remove}
      />
    </div>
  );
}

/** The stored photo at its own aspect ratio with the saved AR labels on top. */
function ShotStage({ shot, url, selected, onSelect }: { shot: CamShot; url: string; selected: TextBox | null; onSelect: (b: TextBox) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="shot-stage" ref={ref} style={{ aspectRatio: `${shot.width} / ${shot.height}` }} data-testid="cam-shot-stage">
      <img className="bg-video" src={url} alt="保存した写真" />
      <ZoomFrame src={url} alt="保存した写真" mode="corner" className="shot-zoom"><span /></ZoomFrame>
      <ArLabels boxes={shot.boxes} width={shot.width} height={shot.height} stage={stage} selectedId={selected?.id} onSelect={onSelect} />
    </div>
  );
}

/** Object URLs for blobs (pass a memoized array), revoked when the list changes or the component unmounts. */
function useObjectUrls(blobs: Blob[] | undefined): string[] {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const u = (blobs ?? []).map((b) => URL.createObjectURL(b));
    setUrls(u);
    return () => u.forEach((x) => URL.revokeObjectURL(x));
  }, [blobs]);
  return urls;
}
