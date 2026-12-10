import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { errorMessage } from '../lib/aws';
import { ensureCurrentReport, newId, saveEntry } from '../lib/db';
import { listPlans, listUserEvents, loadBundled, type AppEvent } from '../lib/events';
import { blobToDataUrl } from '../lib/image';
import { download } from '../lib/report';
import { listCamShots, type CamShot } from '../lib/history';
import { HANDOFF_TTL_DAYS, isHandoffConfigured, pullInto, sendPhotos } from '../lib/handson/handoff';
import { isScreenCaptureSupported, ocrImage, startScreenCapture, type ScreenCapture } from '../lib/handson/capture';
import {
  appendShotNote, deleteLab, deleteShot, getLab, listLabs, listShots, newLabId, patchShot, saveLab, saveShot, type Lab, type Shot,
} from '../lib/handson/db';
import { askNavigator, buildQuestion, QUESTION_MAX, maskSecrets, totalHits, type MaskHits, type NavigatorKind } from '../lib/handson/navigator';
import { safeSourceUrl } from '../lib/rag';
import { clock, dateLabel, memoSummary, orderShots, plainMarkdown, safeFileName, slidesMarkdown } from '../lib/handson/slides';
import { AppIcon, iconEl } from '../ui/icons';
import './handson.css';

/** ハンズオン: capture the lab screen on a PC, keep it with OCR text, and turn it into a memo entry or slides. See HANDSON_DESIGN.md. */
export function HandsOnView() {
  const [labs, setLabs] = useState<Lab[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const refresh = useCallback(async () => setLabs(await listLabs()), []);
  useEffect(() => void refresh(), [refresh]);
  if (!labs) return null;
  if (openId) return <LabDetail key={openId} labId={openId} onBack={() => { setOpenId(null); void refresh(); }} />;
  return <LabList labs={labs} onOpen={setOpenId} />;
}

function LabList({ labs, onOpen }: { labs: Lab[]; onOpen: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<AppEvent[]>([]);
  const showToast = useToast();

  // Read-only: the sessions the user plans to attend or has attended (イベント tab data).
  useEffect(() => {
    void (async () => {
      const [plans, bundled, mine] = await Promise.all([listPlans(), loadBundled(), listUserEvents()]);
      const wanted = new Set(plans.filter((p) => p.status !== 'skipped').map((p) => p.eventId));
      setSessions([...bundled.events, ...mine].filter((e) => wanted.has(e.id)).sort((a, b) => +new Date(a.start) - +new Date(b.start)));
    })().catch(() => setSessions([]));
  }, []);
  const options = useMemo(() => sessions.map((e) => ({ value: e.id, label: e.titleJa ?? e.title })), [sessions]);

  const start = async () => {
    const ev = sessions.find((e) => e.id === sessionId);
    const lab: Lab = {
      id: newLabId(), title: title.trim() || ev?.titleJa || ev?.title || `ハンズオン ${dateLabel(Date.now())} ${clock(Date.now())}`,
      startedAt: Date.now(), updatedAt: Date.now(), ...(ev ? { sessionItemId: ev.id } : {}),
    };
    try {
      await saveLab(lab);
      onOpen(lab.id);
    } catch (e) {
      showToast({ body: `保存できませんでした: ${errorMessage(e)}`, type: 'error', isAutoHide: true });
    }
  };

  return (
    <Stack className="handson" gap={0}>
      <Stack className="handson-scroll" gap={0}>
        <TextInput label="ハンズオンの名前" value={title} onChange={setTitle} placeholder="例: Bedrock AgentCore ワークショップ" width="100%" data-testid="handson-title" />
        {options.length > 0 && (
          <Selector label="参加するセッション (任意)" options={options} value={sessionId} onChange={setSessionId} hasClear placeholder="選ばない" presentation="adaptive" width="100%" data-testid="handson-session" />
        )}
        <Button label="ハンズオンを始める" icon={iconEl('plus')} variant="primary" width="100%" onClick={start} data-testid="handson-start" />
        <PhoneSend />
        {labs.length === 0 ? (
          <Text color="secondary" textWrap="pretty">PC でハンズオンの画面を共有して取り込み、読み取った文字と一緒にこの端末へ保存します。あとでメモや報告書、スライドに使えます。データはこの端末の中だけに保存されます。</Text>
        ) : (
          <List hasDividers aria-label="ハンズオン一覧">
            {labs.map((l) => (
              <ListItem
                key={l.id}
                label={l.title}
                description={`${dateLabel(l.startedAt)} ${clock(l.startedAt)}${l.endedAt ? ' ・ 終了' : ' ・ 実施中'}`}
                startContent={<AppIcon name="monitor" size={24} />}
                onClick={() => onOpen(l.id)}
                data-testid="handson-row"
              />
            ))}
          </List>
        )}
        {labs.length > 0 && <Text size="xsm" color="secondary">削除は各ハンズオンの画面から行えます。</Text>}
      </Stack>
    </Stack>
  );
}

/** Phone side: pick camera-tab photos and put them in the cloud hand-off area; a PC pulls them into a lab (phase 2). */
function PhoneSend() {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<(CamShot & { url: string })[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const showToast = useToast();
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  if (!isHandoffConfigured()) return null;

  const toggleOpen = async () => {
    if (open) { setOpen(false); return; }
    const rows = await listCamShots();
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    const views = rows.map((c) => ({ ...c, url: URL.createObjectURL(c.thumb) }));
    urls.current = views.map((v) => v.url);
    setPhotos(views);
    setPicked(new Set());
    setOpen(true);
  };
  const send = async () => {
    setBusy(true);
    try {
      const r = await sendPhotos(photos.filter((p) => picked.has(p.id)));
      showToast({ body: `${r.sent} 枚を送りました。PC のハンズオンで「スマホからの取り込みを確認」を押してください`, type: 'info', isAutoHide: true });
      setPicked(new Set());
      setOpen(false);
    } catch (e) {
      showToast({ body: `送れませんでした: ${errorMessage(e)}`, type: 'error', isAutoHide: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button label={open ? '写真を選ぶのをやめる' : 'スマホの写真を PC に送る'} icon={iconEl('camera')} onClick={() => void toggleOpen()} data-testid="handson-send-toggle" />
      {open && (
        <Stack className="handson-send" gap={0} data-testid="handson-send">
          <Text size="xsm" color="secondary" textWrap="pretty">カメラタブの写真から、送るものを選びます。選んだ写真は、あなただけが読めるクラウドの領域に置かれ、{HANDOFF_TTL_DAYS} 日で自動的に消えます。写真に写っているアカウント ID やキーに気をつけてください。</Text>
          {photos.length === 0 ? (
            <Text color="secondary">カメラタブで撮った写真がまだありません。</Text>
          ) : (
            <div className="handson-picks">
              {photos.map((p) => (
                <button
                  key={p.id} type="button" className="handson-pick" aria-pressed={picked.has(p.id)} data-testid="handson-pick"
                  aria-label={`${dateLabel(p.at)} ${clock(p.at)} の写真`}
                  onClick={() => setPicked((s) => { const n = new Set(s); if (!n.delete(p.id)) n.add(p.id); return n; })}
                >
                  <img src={p.url} alt="" />
                </button>
              ))}
            </div>
          )}
          <Button label={`選んだ ${picked.size} 枚を送る`} icon={iconEl('upload')} variant="primary" isLoading={busy} isDisabled={picked.size === 0} onClick={() => void send()} data-testid="handson-send-go" />
        </Stack>
      )}
    </>
  );
}

type ShotView = Shot & { url: string };

function LabDetail({ labId, onBack }: { labId: string; onBack: () => void }) {
  const [lab, setLab] = useState<Lab | null>(null);
  const [shots, setShots] = useState<ShotView[]>([]);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ocring, setOcring] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [navOpen, setNavOpen] = useState<{ id: string; kind: NavigatorKind } | null>(null);
  const cap = useRef<ScreenCapture | null>(null);
  const urls = useRef<string[]>([]);
  const alive = useRef(true);
  const showToast = useToast();
  const supported = useMemo(isScreenCaptureSupported, []);
  const flash = (body: string, type: 'info' | 'error' = 'info') => showToast({ body, type, isAutoHide: true });

  const reload = useCallback(async () => {
    const rows = await listShots(labId);
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    const views = rows.map((s) => ({ ...s, url: URL.createObjectURL(s.thumb) }));
    urls.current = views.map((v) => v.url);
    if (alive.current) setShots(views);
  }, [labId]);

  useEffect(() => {
    alive.current = true;
    void getLab(labId).then((l) => alive.current && setLab(l ?? null));
    void reload();
    return () => {
      // Leaving the tab (or the lab) releases the shared screen.
      alive.current = false;
      cap.current?.stop();
      cap.current = null;
      urls.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [labId, reload]);

  const runOcr = async (shot: Shot) => {
    setOcring((s) => new Set(s).add(shot.id));
    try {
      const text = await ocrImage(shot.image);
      await patchShot(shot.id, { ocrText: text });
      if (!text.trim() && alive.current) flash('文字は見つかりませんでした');
    } catch (e) {
      if (alive.current) flash(`文字を読み取れませんでした (画面は保存済み): ${errorMessage(e)}`, 'error');
    } finally {
      if (alive.current) setOcring((s) => { const n = new Set(s); n.delete(shot.id); return n; });
      if (alive.current) await reload();
    }
  };

  const share = async () => {
    setBusy(true);
    try {
      cap.current = await startScreenCapture(() => { cap.current = null; if (alive.current) { setSharing(false); flash('画面の共有が終わりました'); } });
      setSharing(true);
    } catch (e) {
      const denied = e instanceof DOMException && e.name === 'NotAllowedError';
      flash(denied ? '画面の共有が許可されませんでした' : `画面を共有できませんでした: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const stopSharing = () => { cap.current?.stop(); cap.current = null; setSharing(false); };

  const grab = async () => {
    if (!cap.current) return;
    setBusy(true);
    try {
      const f = await cap.current.grab();
      const shot: Shot = { id: newId(), labId, at: Date.now(), image: f.image, thumb: f.thumb, ocrText: '', source: 'pc' };
      await saveShot(shot); // stored first: a failing OCR never loses the screenshot
      await reload();
      flash('画面を取り込みました');
      void runOcr(shot);
    } catch (e) {
      flash(`取り込めませんでした: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const pull = async () => {
    setPulling(true);
    try {
      const r = await pullInto(labId);
      await reload();
      if (!alive.current) return;
      const failed = r.failed ? `。${r.failed} 枚は取り込めませんでした` : '';
      flash(r.added ? `スマホの写真を ${r.added} 枚取り込みました${failed}` : `新しいスマホの写真はありません${failed}`, r.failed ? 'error' : 'info');
    } catch (e) {
      if (alive.current) flash(`スマホからの取り込みを確認できませんでした: ${errorMessage(e)}`, 'error');
    } finally {
      if (alive.current) setPulling(false);
    }
  };
  const endLab = async () => {
    if (!lab) return;
    const next = { ...lab, endedAt: lab.endedAt ? undefined : Date.now() };
    await saveLab(next);
    setLab(next);
    if (next.endedAt) stopSharing();
  };
  const rename = async (title: string) => {
    if (!lab || !title.trim() || title === lab.title) return;
    const next = { ...lab, title: title.trim() };
    await saveLab(next);
    setLab(next);
  };

  const addToMemo = async () => {
    if (!lab) return;
    try {
      const report = await ensureCurrentReport();
      await saveEntry({ id: newId(), reportId: report.id, at: Date.now(), kind: 'text', text: memoSummary(lab, shots) });
      flash(`メモ「${report.title}」に追加しました`);
    } catch (e) {
      flash(`メモに追加できませんでした: ${errorMessage(e)}`, 'error');
    }
  };
  const exportSlides = async () => {
    if (!lab) return;
    const images: Record<string, string> = {};
    for (const s of shots) images[s.id] = await blobToDataUrl(s.image);
    download(new Blob([slidesMarkdown(lab, shots, images)], { type: 'text/markdown' }), safeFileName(lab.title, 'md'));
    flash('スライド用の Markdown を書き出しました');
  };
  const copyText = async () => {
    if (!lab) return;
    try {
      await navigator.clipboard.writeText(plainMarkdown(lab, shots));
      flash('テキストをコピーしました');
    } catch {
      flash('コピーできませんでした', 'error');
    }
  };
  const remove = async () => {
    stopSharing();
    await deleteLab(labId);
    onBack();
  };

  if (!lab) return <p className="empty"><Spinner label="読み込み中" /></p>;
  const steps = new Map(orderShots(shots).map((s) => [s.id, s.step]));

  return (
    <Stack className="handson" gap={0}>
      <Stack className="handson-scroll" gap={0}>
        <Button label="一覧に戻る" icon={iconEl('back')} variant="ghost" onClick={onBack} data-testid="handson-back" />
        <LabTitle title={lab.title} onCommit={rename} />
        <Button label="スマホからの取り込みを確認" icon={iconEl('refresh')} isLoading={pulling} isDisabled={!isHandoffConfigured()} onClick={pull} data-testid="handson-pull" />
        {!supported && (
          <Banner status="info" title="この端末では画面を共有できません" description="画面の共有は PC のブラウザ (Chrome・Edge・Firefox など) で使えます。スマホでは、PC で取り込んだ内容を見る使い方になります。" collapsible={false} data-testid="handson-unsupported" />
        )}
        <Stack className="handson-row2" gap={0}>
          {sharing ? (
            <>
              <Button label="画面を取り込む" icon={iconEl('camera')} variant="primary" isLoading={busy} onClick={grab} data-testid="handson-grab" />
              <Button label="共有を止める" icon={iconEl('stop')} onClick={stopSharing} data-testid="handson-stop" />
            </>
          ) : (
            <Button label="画面を共有" icon={iconEl('monitor')} variant="primary" isDisabled={!supported || !!lab.endedAt} isLoading={busy} onClick={share} data-testid="handson-share" />
          )}
          <Button label={lab.endedAt ? '再開する' : 'ハンズオンを終える'} onClick={endLab} data-testid="handson-end" />
        </Stack>
        {sharing && <Text size="xsm" color="secondary" textWrap="pretty" role="status" data-testid="handson-sharing">画面を共有中です。進めた手順ごとに「画面を取り込む」を押してください。</Text>}

        {shots.length === 0 && <Text color="secondary" textWrap="pretty">取り込んだ画面はまだありません。</Text>}
        {shots.map((s) => (
          <Stack className="handson-shot" gap={0} key={s.id} data-testid="handson-shot">
            <Stack className="handson-shot-head" gap={0}>
              <Text type="label">{`手順 ${steps.get(s.id)} ・ ${clock(s.at)}${s.source === 'phone' ? ' ・ スマホの写真' : ''}`}</Text>
              <IconButton label="この取り込みを削除" icon={iconEl('trash')} variant="ghost" onClick={async () => { await deleteShot(s.id); await reload(); }} data-testid="handson-shot-delete" />
            </Stack>
            <img className="handson-thumb" src={s.url} alt={`手順 ${steps.get(s.id)} の画面`} data-testid="handson-thumb" />
            {ocring.has(s.id) && <span className="with-icon" role="status"><Spinner label="文字を読み取り中" /><Text color="secondary">文字を読み取り中</Text></span>}
            <ShotText shot={s} onSave={async (patch) => { await patchShot(s.id, patch); await reload(); }} />
            {!s.ocrText && !ocring.has(s.id) && (
              <Button label="もう一度読み取る" icon={iconEl('refresh')} onClick={() => void runOcr(s)} data-testid="handson-ocr-retry" />
            )}
            <Stack className="handson-row2" gap={0}>
              <Button label="次にやること" isDisabled={!s.ocrText.trim()} onClick={() => setNavOpen({ id: s.id, kind: 'next' })} data-testid="handson-nav-next" />
              <Button label="エラーの原因" isDisabled={!s.ocrText.trim()} onClick={() => setNavOpen({ id: s.id, kind: 'error' })} data-testid="handson-nav-error" />
            </Stack>
            {navOpen?.id === s.id && (
              <NavigatorPanel
                key={`${s.id}-${navOpen.kind}`} shot={s} kind={navOpen.kind}
                onClose={() => setNavOpen(null)} onChanged={reload} flash={flash}
              />
            )}
          </Stack>
        ))}

        <Button label="メモに追加" icon={iconEl('notebook')} variant="primary" width="100%" isDisabled={shots.length === 0} onClick={addToMemo} data-testid="handson-memo" />
        <Stack className="handson-row2" gap={0}>
          <Button label="スライド用に書き出す" icon={iconEl('download')} isDisabled={shots.length === 0} onClick={() => void exportSlides()} data-testid="handson-slides" />
          <Button label="テキストをコピー" icon={iconEl('copy')} onClick={copyText} data-testid="handson-copy" />
        </Stack>
        {confirmDelete ? (
          <Stack className="handson-row2" gap={0}>
            <Button label="削除する" variant="primary" onClick={() => void remove()} data-testid="handson-delete-confirm" />
            <Button label="やめる" variant="ghost" onClick={() => setConfirmDelete(false)} />
          </Stack>
        ) : (
          <Button label="このハンズオンを削除" icon={iconEl('trash')} variant="ghost" onClick={() => setConfirmDelete(true)} data-testid="handson-delete" />
        )}
      </Stack>
    </Stack>
  );
}

/** Editable OCR text and note for one capture; saved when the field loses focus. */
function ShotText({ shot, onSave }: { shot: Shot; onSave: (p: { ocrText?: string; note?: string }) => Promise<void> }) {
  const [ocr, setOcr] = useState(shot.ocrText);
  const [note, setNote] = useState(shot.note ?? '');
  useEffect(() => setOcr(shot.ocrText), [shot.ocrText]);
  return (
    <>
      <TextArea label="読み取った文字" value={ocr} onChange={setOcr} onBlur={() => ocr !== shot.ocrText && void onSave({ ocrText: ocr })} rows={4} width="100%" controlClassName="ta-auto" data-testid="handson-ocr" />
      <TextInput label="メモ" value={note} onChange={setNote} onBlur={() => note !== (shot.note ?? '') && void onSave({ note })} placeholder="この手順で気づいたこと" width="100%" data-testid="handson-note" />
    </>
  );
}

function LabTitle({ title, onCommit }: { title: string; onCommit: (t: string) => Promise<void> }) {
  const [v, setV] = useState(title);
  return <TextInput label="ハンズオン名" value={v} onChange={setV} onBlur={() => void onCommit(v)} width="100%" data-testid="handson-lab-title" />;
}

const KIND_LABEL: Record<keyof MaskHits, string> = {
  accessKey: 'アクセスキー', secretKey: '秘密キー', arnAccount: 'ARN のアカウント ID', accountId: 'アカウント ID', email: 'メール', token: 'トークン',
};

/** Navigator for one capture: confirm the masked text, ask the AWS-docs-grounded ask pipeline, show the answer with sources. */
function NavigatorPanel({ shot, kind, onClose, onChanged, flash }: {
  shot: Shot; kind: NavigatorKind; onClose: () => void; onChanged: () => Promise<void>; flash: (b: string, t?: 'info' | 'error') => void;
}) {
  const [userQ, setUserQ] = useState('');
  const built = useMemo(() => buildQuestion(kind, shot.ocrText, userQ), [kind, shot.ocrText, userQ]);
  const [text, setText] = useState<string | null>(null); // null: follow `built`; string: the user edited the sent text
  const shown = text ?? built.question;
  const hits = useMemo(() => (text === null ? built.hits : maskSecrets(text).hits), [text, built]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ctl = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; ctl.current?.abort(); }; }, []);
  const saved = shot.navigator && shot.navigator.kind === kind ? shot.navigator : undefined;
  const [fresh, setFresh] = useState(false); // the saved answer was produced in this panel (offer 「メモに追加」)
  const over = shown.length > QUESTION_MAX;

  const send = async () => {
    const c = new AbortController();
    ctl.current = c;
    setBusy(true);
    setError('');
    try {
      const q = maskSecrets(shown).text.slice(0, QUESTION_MAX);
      const r = await askNavigator(q, c.signal);
      if (c.signal.aborted || !alive.current) return;
      if (!r.answer.trim()) throw new Error('empty');
      await patchShot(shot.id, {
        navigator: { kind, question: q, answer: r.answer, sources: r.sources.map(({ n, url, title }) => ({ n, url, title })), grounded: r.grounded, at: Date.now() },
      });
      setFresh(true);
      await onChanged();
    } catch (e) {
      if (c.signal.aborted || !alive.current) return;
      setError(!navigator.onLine ? 'オフラインです。接続を確認してからもう一度お試しください。入力した内容は残っています。' : `もう一度お試しください。入力した内容は残っています。(${errorMessage(e)})`);
    } finally {
      if (ctl.current === c) ctl.current = null;
      if (alive.current) setBusy(false);
    }
  };
  const cancel = () => { ctl.current?.abort(); setBusy(false); };
  const close = () => { ctl.current?.abort(); onClose(); };
  const addNote = async () => {
    if (!saved) return;
    const urls = saved.sources.filter((s) => safeSourceUrl(s.url)).map((s) => s.url);
    try {
      await appendShotNote(shot.id, [saved.answer, ...urls].join('\n'));
      await onChanged();
      flash('メモに追加しました');
    } catch (e) {
      flash(`メモに追加できませんでした: ${errorMessage(e)}`, 'error');
    }
  };

  return (
    <Stack className="handson-nav" gap={0} data-testid="handson-nav">
      <Text type="label">{kind === 'next' ? '次にやること' : 'エラーの原因'}</Text>
      <TextInput label="質問 (任意)" value={userQ} onChange={(v) => { setUserQ(v); setText(null); }} placeholder="例: リージョンは東京です" width="100%" isDisabled={busy} data-testid="handson-nav-q" />
      <TextArea label="送る内容 (直せます)" value={shown} onChange={setText} rows={5} width="100%" isDisabled={busy} controlClassName="ta-auto" data-testid="handson-nav-text" />
      <Text size="xsm" color={over ? 'primary' : 'secondary'} role={over ? 'alert' : undefined} data-testid="handson-nav-count">{`${shown.length} / ${QUESTION_MAX} 文字${over ? ' (長すぎます)' : ''}`}</Text>
      <Text size="xsm" color="secondary" textWrap="pretty" data-testid="handson-nav-hits">
        {totalHits(hits) > 0
          ? `伏せた項目: ${(Object.keys(hits) as (keyof MaskHits)[]).filter((k) => hits[k] > 0).map((k) => `${KIND_LABEL[k]} ${hits[k]} 件`).join('、')}`
          : '伏せた項目はありません'}
      </Text>
      <Text size="xsm" color="secondary" textWrap="pretty">AWS の公式ドキュメントを検索するため、この文が AWS の質問サービスに送られます。送る前にもう一度キーや ID を伏せます。途中でやめても、サーバー側の処理は止まらない場合があります。</Text>
      <Stack className="handson-row2" gap={0}>
        {busy
          ? <Button label="中断する" onClick={cancel} data-testid="handson-nav-abort" />
          : <Button label="送信する" variant="primary" isDisabled={over || !shown.trim()} onClick={() => void send()} data-testid="handson-nav-send" />}
        <Button label="キャンセル" variant="ghost" onClick={close} data-testid="handson-nav-cancel" />
      </Stack>
      {busy && <span className="with-icon" role="status"><Spinner label="回答を取得中" /><Text color="secondary">回答を取得中 (10〜20 秒かかります)</Text></span>}
      {error && <Banner status="error" title="回答を取得できませんでした" description={error} collapsible={false} data-testid="handson-nav-error-msg" />}
      {saved && (
        <Stack className="handson-nav-answer" gap={0} data-testid="handson-nav-answer">
          {saved.grounded
            ? <Text size="xsm" color="secondary" textWrap="pretty" data-testid="handson-nav-grounded">この回答は AWS の公式情報 (ドキュメント) をもとにしています。</Text>
            : <Banner status="warning" title="公式の情報が見つかりませんでした" description="この回答は AWS の公式情報で確認できていません。参考程度にしてください。" collapsible={false} data-testid="handson-nav-ungrounded" />}
          <Text textWrap="pretty" data-testid="handson-nav-answer-text">{saved.answer}</Text>
          {saved.sources.length > 0 && (
            <ul className="handson-nav-sources" aria-label="出典">
              {saved.sources.filter((s) => safeSourceUrl(s.url)).map((s) => (
                <li key={s.n}><a href={s.url} target="_blank" rel="noopener noreferrer" data-testid="handson-nav-source">{`[${s.n}] ${s.title || s.url}`}</a></li>
              ))}
            </ul>
          )}
          {saved.grounded && fresh && <Button label="メモに追加" icon={iconEl('notebook')} onClick={() => void addNote()} data-testid="handson-nav-addnote" />}
        </Stack>
      )}
    </Stack>
  );
}
