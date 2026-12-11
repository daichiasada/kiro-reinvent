import { PhotoGalleryProvider, ZoomImage } from '../ui/ZoomFrame';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { newId } from '../lib/db';
import { laIso, laTime } from '../lib/eventsParse';
import { HOTELS, VENUES } from '../lib/venues';
import { canDelete, deleteSource, editEntryText, patchOverride, setCover } from '../lib/timeline/actions';
import { summarizeSession, type Draft } from '../lib/timeline/aiReport';
import { timeLabel } from '../lib/timeline/export';
import type { TimelineData } from '../lib/timeline/load';
import { mapTargetOf, openMapAt, openOwnHistoryAt, ownTargetOf } from '../lib/timeline/link';
import { dayKey, fmtDay, fmtTime } from '../lib/timeline/time';
import { groupIndex, photoGroups } from '../lib/timeline/photoGroups';
import { isOpKind, type TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import type { SharedTimeline } from '../lib/shareSync/readonlySource';
import { OpDetail } from './TimelineOps';
import { MakeSummary } from './TimelineSummary';
import { ConvBody } from './TimelineConv';
import { KIND_ICON, StatusBadge, ZoomPhoto, kindName, AppIcon, useObjectUrl } from './TimelineParts';

interface Props {
  item: TimelineItem | null;
  all: TimelineItem[];
  data: TimelineData | null;
  readOnly: boolean;
  photos?: Record<string, string>;
  /** 閲覧専用の共有 (データは投影から。端末内の記録は使わない)。 */
  shared?: SharedTimeline;
  day: string;
  adding: boolean;
  jst: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onOpen?: (id: string) => void;
  /** Desktop: render in the right pane instead of a bottom sheet. */
  docked?: boolean;
}

const EVIDENCE: Record<string, string> = {
  stamp: 'スタンプまたは参加済みの記録', stay: '会場に滞在した位置の記録', location: '位置の記録', photo: '写真の撮影時刻と場所', memo: 'メモ', manual: '手入力',
  conversation: '会話の記録', ask: '質問の記録', captions: '字幕の利用記録', translate: '翻訳モードの利用記録', voice: '音声操作の記録', reco: 'おすすめ生成の記録', report: '報告書の記録', announce: 'アナウンス待ち受けの記録',
};

/** Detail sheet: session overview, enlarged photo, edit memo, fix time, hide, delete, attach / detach, and the manual "I was here". */
export function TimelineDetail(p: Props) {
  const { item } = p;
  if (p.docked) {
    return (
      <VStack data-testid="tl-pane">
        {(item || p.adding) && (
          <HStack justify="end"><IconButton label="詳細を閉じる" icon={iconEl('close')} variant="ghost" onClick={p.onClose} data-testid="tl-pane-close" /></HStack>
        )}
        {p.adding ? <AddHere {...p} /> : item ? <ItemDetail key={item.id} {...p} item={item} /> : (
          <VStack align="center" justify="center" padding={6} data-testid="tl-pane-empty"><Text color="secondary" textWrap="balance">左の一覧から項目を選ぶと、ここに詳細が出ます。</Text></VStack>
        )}
      </VStack>
    );
  }
  return (
    <BottomSheet isOpen={!!item || p.adding} onOpenChange={(o) => !o && p.onClose()} label={p.adding ? 'ここにいたを追加' : '詳細'} height="tall">
      {p.adding ? <AddHere {...p} /> : item ? <ItemDetail key={item.id} {...p} item={item} /> : null}
    </BottomSheet>
  );
}

const timeOf = (ms: number) => laTime(ms);

function AddHere({ day, onClose, onChanged }: Props) {
  const [title, setTitle] = useState('');
  const [place, setPlace] = useState('');
  const [start, setStart] = useState('12:00');
  const [end, setEnd] = useState('13:00');
  const [err, setErr] = useState<string | null>(null);
  const showToast = useToast();
  const options = [{ value: '', label: '(場所を選ばない)' }, ...[...VENUES, ...HOTELS].map((v) => ({ value: v.id, label: v.name }))];
  const save = async () => {
    const s = +new Date(laIso(day, start));
    const e = +new Date(laIso(day, end));
    if (!title.trim() && !place) return setErr('題名か場所を入れてください');
    if (!(e >= s)) return setErr('終了は開始より後にしてください');
    const name = [...VENUES, ...HOTELS].find((v) => v.id === place)?.name;
    try {
      await patchOverride(`manual:${newId()}`, { manual: { title: title.trim() || name || 'ここにいた', placeId: place || undefined, start: s, end: e } });
      showToast({ body: '追加しました', isAutoHide: true });
      onClose();
      await onChanged();
    } catch (x) {
      setErr(errorMessage(x));
    }
  };
  return (
    <div className="sheet-col" data-testid="tl-add-sheet">
      <Heading level={3}>ここにいた</Heading>
      <Text color="secondary" textWrap="pretty">{`${fmtDay(day)} に、いた場所と時間を手で残します (ラスベガス時間)。`}</Text>
      <TextInput label="題名 (任意)" value={title} onChange={setTitle} placeholder="例: 同僚とランチ" width="100%" data-testid="tl-add-title" />
      <Selector label="場所" options={options} value={place} onChange={setPlace} presentation="adaptive" width="100%" data-testid="tl-add-place" />
      <div className="row2">
        <label className="field"><Text type="label">開始</Text><input type="time" value={start} onChange={(e) => setStart(e.target.value)} data-testid="tl-add-start" /></label>
        <label className="field"><Text type="label">終了</Text><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="tl-add-end" /></label>
      </div>
      {err && <Banner status="error" title={err} collapsible={false} />}
      <Button label="追加" variant="primary" onClick={() => void save()} data-testid="tl-add-save" />
    </div>
  );
}

function ItemDetail({ item, all, data, readOnly, photos, shared, jst, onClose, onChanged, onOpen }: Props & { item: TimelineItem }) {
  const showToast = useToast();
  const entry = data?.entries.get(item.refs.find((r) => r.type === 'entry')?.id ?? '');
  const editable = !readOnly && !!entry && item.kind !== 'stay';
  const [text, setText] = useState(item.text ?? '');
  const [start, setStart] = useState(timeOf(item.start));
  const [end, setEnd] = useState(timeOf(item.end));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [ai, setAi] = useState<{ busy: boolean; draft?: Draft; err?: string }>({ busy: false });
  const full = data?.blobs.get(item.id)?.full;
  const bigUrl = useObjectUrl(full);
  const [sharedBig, setSharedBig] = useState<string>();
  useEffect(() => {
    const h = shared?.photoHashOf.get(item.id);
    if (!shared || !h) return;
    let dead = false;
    shared.resolver.resolve(h).then((u) => { if (!dead) setSharedBig(u); }, () => undefined);
    return () => { dead = true; };
  }, [shared, item.id]);
  const big = photos?.[item.id] ?? sharedBig ?? bigUrl;
  const sessions = all.filter((i) => i.kind === 'session' && !i.hidden && dayKey(i.start) === dayKey(item.start));
  const group = useMemo(() => {
    const gs = photoGroups(all);
    return item.kind === 'session' ? gs.find((g) => g.key === `session:${item.id}`) : groupIndex(gs).get(item.id);
  }, [all, item]);
  const inGroup = new Set(group?.members.map((m) => m.id));
  const kids = item.attachments.map((a) => all.find((i) => i.id === a)).filter((x): x is TimelineItem => !!x && !inGroup.has(x.id));
  const loose = !['session', 'stay', 'move'].includes(item.kind);
  const photoSrc = (id: string) => { const h = shared?.photoHashOf.get(id); return h && shared ? { resolve: () => shared.resolver.resolve(h) } : photoSrcLocal(id); };
  const photoSrcLocal = (id: string) => (photos?.[id] ? { url: photos[id] } : data?.blobs.get(id) ? { blob: data.blobs.get(id)!.thumb, small: data.blobs.get(id)!.thumb !== data.blobs.get(id)!.full, full: data.blobs.get(id)!.full } : undefined);
  // 共有では字幕の本文と要約を共有の投影から渡す (端末内の保存先は読まない)。
  const sharedSummary = shared?.summaries.get(item.id);
  const sharedCaption = shared && item.kind === 'captions'
    ? { lines: shared.captionText.get(item.id) ?? [], summary: sharedSummary ? { ...sharedSummary, createdAt: 0, model: '', sampled: false } : undefined }
    : undefined;
  const s = item.session;
  const mapTarget = readOnly ? null : mapTargetOf(item, Date.now());
  const ownTarget = readOnly ? null : ownTargetOf(item, Date.now());

  useEffect(() => setText(item.text ?? ''), [item.text]);

  const run = async (fn: () => Promise<unknown>, done: string, close = false) => {
    try {
      await fn();
      showToast({ body: done, isAutoHide: true });
      await onChanged();
      if (close) onClose();
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };
  const saveTime = () => {
    const sMs = +new Date(laIso(dayKey(item.start), start));
    const eMs = item.end > item.start + 60_000 ? +new Date(laIso(dayKey(item.start), end)) : sMs;
    if (!(eMs >= sMs)) return showToast({ body: '終了は開始より後にしてください', type: 'error', isAutoHide: true });
    void run(() => patchOverride(item.id, { start: sMs, end: eMs }), '時刻を直しました');
  };
  const attachOptions = [{ value: '', label: '自動 (時間と場所から)' }, { value: 'none', label: 'どのセッションにも付けない' }, ...sessions.map((x) => ({ value: x.id, label: `${fmtTime(x.start)} ${x.session?.code ?? ''} ${x.title}`.replace('  ', ' ') }))];
  const ov = data?.overrides.find((o) => o.id === item.id);
  const attachValue = ov?.attachTo === null ? 'none' : (ov?.attachTo ?? '');

  return (
    <div className="sheet-col tl-detail" data-testid="tl-detail">
      <div className="sheet-head">
        <Heading level={3}><span className="with-icon"><AppIcon name={KIND_ICON[item.kind]} size={20} color="accent" />{kindName(item.kind)}</span></Heading>
        <StatusBadge item={item} />
      </div>
      <Text weight="semibold" textWrap="pretty" data-testid="tl-detail-title">{item.title}</Text>
      <Text size="sm" color="secondary" textWrap="pretty">{`${fmtDay(dayKey(item.start))} ${timeLabel(item, jst ? 'both' : 'la')}${item.placeName ? ` / ${item.placeName}` : ''}`}</Text>
      {mapTarget && (
        <div className="tl-maplink" data-testid="tl-map-link">
          <Button label={mapTarget.at !== undefined ? '地図で見る (この時刻)' : '地図で見る'} icon={iconEl('map')} onClick={() => { openMapAt(mapTarget); onClose(); }} data-testid="tl-open-map" />
          {mapTarget.at === undefined && <Text size="sm" color="secondary" textWrap="pretty">地図は30日間分の位置しか残らないため、場所だけを表示します。</Text>}
        </div>
      )}
      {ownTarget && (
        <div className="tl-maplink" data-testid="tl-own-link">
          <Button label="自分の記録で見る (この日この時刻)" icon={iconEl('clock')} onClick={() => { openOwnHistoryAt(ownTarget); onClose(); }} data-testid="tl-open-own" />
        </div>
      )}
      {item.edited && <Text size="sm" color="secondary">時刻は手で直しています</Text>}
      {item.status === 'inferred' && <Text size="sm" color="secondary" textWrap="pretty">位置の記録がないため、写真などの撮影場所から推定した滞在です。</Text>}
      {item.hidden && <Text size="sm" color="secondary">この項目は非表示です。書き出しにも含まれません。</Text>}

      {big && <ZoomImage className="tl-big" src={big} alt={`${fmtTime(item.start)} の写真`} testId="tl-photo-big" />}

      {s && (
        <dl className="tl-facts" data-testid="tl-session">
          <dt>題名</dt><dd>{s.titleJa ?? s.title}</dd>
          {s.titleJa && s.titleJa !== s.title && <><dt>原題</dt><dd>{s.title}</dd></>}
          {s.code && <><dt>コード</dt><dd>{s.code}</dd></>}
          <dt>形式</dt><dd>{s.typeLabel}</dd>
          {s.levelLabel && <><dt>レベル</dt><dd>{s.levelLabel}</dd></>}
          {s.trackJa && <><dt>トラック</dt><dd>{s.trackJa}</dd></>}
          <dt>場所</dt><dd>{[item.placeName, s.room].filter(Boolean).join(' / ') || '未設定'}</dd>
          <dt>日時</dt><dd>{`${fmtDay(dayKey(item.start))} ${timeLabel(item, jst ? 'both' : 'la')}`}</dd>
          <dt>根拠</dt><dd>{item.evidence.map((e) => EVIDENCE[e] ?? e).join('、') || '参加予定のみ'}</dd>
          {s.link && <><dt>出典</dt><dd><a href={s.link} target="_blank" rel="noopener noreferrer" data-testid="tl-source">公式カタログで開く<AppIcon name="external" size={16} /></a></dd></>}
        </dl>
      )}
      {item.kind !== 'session' && item.evidence.length > 0 && <Text size="sm" color="secondary" textWrap="pretty">{`根拠: ${item.evidence.map((e) => EVIDENCE[e] ?? e).join('、')}`}</Text>}

      {!readOnly && data && (item.kind === 'conv' || item.kind === 'captions') && <MakeSummary item={item} data={data} onChanged={onChanged} />}
      {data && (item.kind === 'conv' || item.kind === 'translate') && (
        <ConvBody convIds={item.kind === 'conv' ? item.refs.filter((r) => r.type === 'conv').map((r) => r.id) : ((item.ops?.[0]?.data as { convIds?: string[] } | undefined)?.convIds ?? [])} convs={data.convs} />
      )}
      {shared?.truncated && (item.kind === 'conv' || item.kind === 'captions') && <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-trunc-note">共有の大きさの上限のため、一部の本文を省略しています。この記録の本文も含まれていないことがあります。</Text>}
      {(item.ops || sharedCaption) && <OpDetail item={item} onOpen={onOpen} onChanged={onChanged} photoOf={photoSrc} atOf={(id) => (shared ? all.find((i) => i.id === id)?.start : data?.entries.get(id.replace(/^entry:/, ''))?.at)} sharedCaption={sharedCaption} />}

      {item.kind === 'session' && !readOnly && (
        <section className="tl-section" aria-label="AI による要約" data-testid="tl-ai">
          <Button
            label={ai.draft ? 'もう一度要約' : 'AI で1〜2行に要約'}
            icon={iconEl('sparkles')}
            isDisabled={ai.busy}
            onClick={() => {
              setAi({ busy: true });
              summarizeSession(item, kids).then((draft) => setAi({ busy: false, draft }), (e) => setAi({ busy: false, err: errorMessage(e) }));
            }}
            data-testid="tl-ai-run"
          />
          {ai.busy && <Spinner size="sm" label="要約中" />}
          {ai.err && <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-ai-error">{`要約できませんでした: ${ai.err}`}</Text>}
          {ai.draft && (
            <div data-testid="tl-ai-result">
              <Text size="sm" color="secondary">AI による推定 (題名とあなたのメモだけから作成)</Text>
              <Text textWrap="pretty">{ai.draft.markdown}</Text>
              {ai.draft.warnings.length > 0 && <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-ai-warn">{`注意: ${ai.draft.warnings.map((w) => w.message).join(' / ')}`}</Text>}
            </div>
          )}
          {!ai.draft && !ai.busy && <Text size="sm" color="secondary" textWrap="pretty">題名とメモだけを AI に送ります。セッションの説明文は使いません。</Text>}
        </section>
      )}

      {group && (
        <PhotoGalleryProvider>
          <section className="tl-section" aria-label="この写真グループ" data-testid="tl-group">
            <Heading level={4}>{`${group.members.length}枚の写真`}</Heading>
            {!readOnly && <Text size="sm" color="secondary" textWrap="pretty">代表にした写真が、タイムラインに表示されます。</Text>}
            {group.members.map((m) => (
              <div className="tl-kidrow" key={m.id} data-testid="tl-group-photo" data-photo-id={m.id}>
                {photoSrc(m.id) && <ZoomPhoto src={photoSrc(m.id)} alt={`${fmtTime(m.start)} の写真`} className="tl-kid-photo" />}
                <Text size="sm" textWrap="pretty" className="tl-kid-text">{`${fmtTime(m.start)}${m.id === group.cover.id ? ' (代表)' : ''}`}</Text>
                {!readOnly && m.id !== group.cover.id && (
                  <Button label="この写真を代表にする" icon={iconEl('check')} onClick={() => void run(() => setCover(m.id, group.members.map((x) => x.id)), '代表の写真を変えました')} data-testid="tl-cover-set" />
                )}
              </div>
            ))}
          </section>
        </PhotoGalleryProvider>
      )}

      {kids.length > 0 && (
        <PhotoGalleryProvider>
          <section className="tl-section" aria-label="このセッションに付いている記録">
            <Heading level={4}>付いている記録</Heading>
            {kids.map((c) => (
              <div className="tl-kidrow" key={c.id} data-testid="tl-kid">
                <AppIcon name={KIND_ICON[c.kind]} size={16} />
                {photoSrc(c.id) && <ZoomPhoto src={photoSrc(c.id)} alt={`${fmtTime(c.start)} の写真`} className="tl-kid-photo" />}
                <Text size="sm" textWrap="pretty" className="tl-kid-text">{`${fmtTime(c.start)} ${isOpKind(c.kind) ? c.title : c.text || c.title}`}</Text>
                {!readOnly && <Button label="外す" icon={iconEl('undo')} onClick={() => void run(() => patchOverride(c.id, { attachTo: null }), 'セッションから外しました')} data-testid="tl-detach" />}
              </div>
            ))}
          </section>
        </PhotoGalleryProvider>
      )}

      {editable && entry && (
        <section className="tl-section">
          <TextArea label={item.kind === 'photo' ? '写真の説明' : 'メモ'} value={text} onChange={setText} rows={3} width="100%" data-testid="tl-edit-text" />
          <Button label="内容を保存" isDisabled={text === (item.text ?? '')} onClick={() => void run(() => editEntryText(entry, text), '保存しました')} data-testid="tl-edit-save" />
        </section>
      )}

      {!readOnly && item.kind !== 'session' && item.kind !== 'move' && (
        <section className="tl-section">
          <Heading level={4}>時刻を直す (ラスベガス時間)</Heading>
          <div className="row2">
            <label className="field"><Text type="label">開始</Text><input type="time" value={start} onChange={(e) => setStart(e.target.value)} data-testid="tl-time-start" /></label>
            {item.end > item.start + 60_000 && <label className="field"><Text type="label">終了</Text><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="tl-time-end" /></label>}
          </div>
          <Button label="時刻を保存" onClick={saveTime} data-testid="tl-time-save" />
        </section>
      )}

      {!readOnly && loose && sessions.length > 0 && (
        <section className="tl-section">
          <Selector
            label="付けるセッション"
            options={attachOptions}
            value={attachValue}
            onChange={(v) => void run(() => patchOverride(item.id, { attachTo: v === '' ? undefined : v === 'none' ? null : v }), 'セッションとの紐付けを変えました')}
            presentation="adaptive"
            width="100%"
            data-testid="tl-attach"
          />
        </section>
      )}

      {!readOnly && (
        <div className="sheet-actions">
          {item.hidden
            ? <Button label="表示に戻す" icon={iconEl('eye')} onClick={() => void run(() => patchOverride(item.id, { hidden: false }), '表示に戻しました')} data-testid="tl-unhide" />
            : <Button label="非表示" icon={iconEl('eyeOff')} onClick={() => void run(() => patchOverride(item.id, { hidden: true }), '非表示にしました', true)} data-testid="tl-hide" />}
          {(canDelete(item) || item.refs[0]?.type === 'manual') && <Button label="削除" icon={iconEl('trash')} variant="destructive" onClick={() => setConfirmDelete(true)} data-testid="tl-delete" />}
        </div>
      )}
      <AlertDialog
        isOpen={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="この記録を削除しますか?"
        description={item.ops ? '操作の記録だけを、このスマホから削除します。元に戻せません。' : '元になった記録 (メモ、写真、会話など) ごとこのスマホから削除され、元に戻せません。タイムラインから消すだけなら「非表示」を使ってください。'}
        actionLabel="削除"
        cancelLabel="キャンセル"
        onAction={() => { setConfirmDelete(false); void run(() => deleteSource(item), '削除しました', true); }}
      />
    </div>
  );
}
