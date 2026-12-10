import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Switch } from '@astryxdesign/core/Switch';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { INDEX_DEFAULT_TITLE, deleteShareRecord, hasExtraCategory, indexCandidates, indexUrl, isShareConfigured, listIndexes, listShares, loadExtraPool, loadSummaryPool, publishIndex, publishShare, revokeIndex, revokeShare, shareMarkdownUrl, shareViewerUrl, type IndexRecord, type ShareRecord } from '../lib/share';
import {
  CATEGORY_LABEL, CATEGORY_ORDER, CATEGORY_SHORT, DEFAULT_CATEGORIES, MAX_DESC, MAX_TITLE, NEVER_SHARED, filterSummaries, passcodeError, previewCounts, previewEntries, previewText,
  type PreviewEntry, type RefSummary, type ShareCategories, type ShareExtraPool,
} from '../lib/shareRef';
import { patchOverride } from '../lib/timeline/actions';
import { dayKey, fmtDay, fmtTime } from '../lib/timeline/time';
import type { TimelineData } from '../lib/timeline/load';
import type { Override, TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { AppIcon } from './TimelineParts';
import { TimelineSyncShare } from './TimelineSyncShare';

interface Props {
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
  items: TimelineItem[];
  overrides: Override[];
  data: TimelineData | null;
  /** Called after a 共有に出さない toggle changed the stored overrides, so the parent reloads the timeline. */
  onChanged?: () => void | Promise<void>;
}

/** A small picture of the photo as it will be published (the same blob, shown at thumbnail size). */
function PreviewThumb({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? <img className="share-pv-thumb" src={url} alt="共有される写真" width={48} height={48} /> : <span className="share-pv-thumb" />;
}

const CLAMP = 120;

/** The full text that will be published, folded to a few lines until the owner opens it (the DOM always holds all of it). */
function PreviewBody({ e }: { e: PreviewEntry }) {
  const [open, setOpen] = useState(false);
  const parts = [e.cat === 'summaries' ? e.title : e.text && e.text !== e.title ? e.text : '', ...(e.points ?? []), ...(e.notes ?? []), ...(e.lines ?? [])].filter(Boolean);
  const long = parts.join('').length > CLAMP || parts.length > 2;
  return (
    <>
      <span className={`share-pv-body${long && !open ? ' is-clamped' : ''}`} data-testid="tl-share-item-body">
        {e.cat === 'summaries' ? (
          <>
            <Text size="sm" data-testid="tl-share-item-overview">{e.title}</Text>
            {e.points?.map((p, i) => <Text key={`p${i}`} size="sm" color="secondary" data-testid="tl-share-item-point">{p}</Text>)}
            {e.notes?.map((p, i) => <Text key={`n${i}`} size="sm" color="secondary" data-testid="tl-share-item-note">{p}</Text>)}
          </>
        ) : e.lines ? (
          e.lines.map((p, i) => <Text key={`l${i}`} size="sm" color="secondary" data-testid="tl-share-item-line">{p}</Text>)
        ) : e.text && e.text !== e.title ? <Text size="sm" color="secondary" data-testid="tl-share-item-text">{e.text}</Text> : null}
      </span>
      {long && <Button label={open ? '折りたたむ' : '全文を表示'} size="sm" onClick={() => setOpen((v) => !v)} data-testid="tl-share-item-expand" />}
    </>
  );
}

/** 共有リンク (Issue #4): publish a read-only snapshot of the whole timeline, manage existing links, revoke. */
export function TimelineShare({ isOpen, onOpenChange, items, overrides, data, onChanged }: Props) {
  const [shares, setShares] = useState<ShareRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [justPublished, setJustPublished] = useState<ShareRecord | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ShareRecord | null>(null);
  const [cats, setCats] = useState<ShareCategories>(DEFAULT_CATEGORIES);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [passcode, setPasscode] = useState('');
  const [expiry, setExpiry] = useState<'none' | '1' | '7' | '30'>('none');
  const [pool, setPool] = useState<RefSummary[]>([]);
  const [extra, setExtra] = useState<ShareExtraPool>({ history: [], captionText: [] });
  const [markdown, setMarkdown] = useState(false);
  const [confirmExtra, setConfirmExtra] = useState(false);
  const [copiedMd, setCopiedMd] = useState<string | null>(null);
  const [indexes, setIndexes] = useState<IndexRecord[] | null>(null);
  const [idxOff, setIdxOff] = useState<Set<string>>(new Set());
  const [idxTitle, setIdxTitle] = useState('');
  const [idxExpiry, setIdxExpiry] = useState<'none' | '7' | '30'>('7');
  const [idxBusy, setIdxBusy] = useState(false);
  const [confirmRevokeIdx, setConfirmRevokeIdx] = useState<IndexRecord | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<string | null>(null);
  const [reissueTitle, setReissueTitle] = useState<string | null>(null);
  const showToast = useToast();
  const configured = isShareConfigured();
  const hiddenCount = overrides.filter((o) => o.shareHidden).length;

  const shareHiddenIds = useMemo(() => new Set(overrides.filter((o) => o.shareHidden).map((o) => o.id)), [overrides]);
  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    void loadSummaryPool(items).then((r) => alive && setPool(r), () => undefined);
    return () => { alive = false; };
  }, [isOpen, items]);
  const extraOn = hasExtraCategory(cats);
  useEffect(() => {
    if (!isOpen || !extraOn) { setExtra({ history: [], captionText: [] }); return; }
    let alive = true;
    void loadExtraPool(items, cats).then((r) => alive && setExtra(r), () => undefined);
    return () => { alive = false; };
  }, [isOpen, items, cats.history, cats.captionText]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!extraOn) setConfirmExtra(false); }, [extraOn]);
  const summaries = useMemo(() => filterSummaries(pool, items, shareHiddenIds, cats), [pool, items, shareHiddenIds, cats]);
  const photoIds = useMemo(() => new Set(data ? [...data.blobs.keys()] : []), [data]);
  const counts = useMemo(() => previewCounts(items, shareHiddenIds, cats, photoIds, summaries.length, extra), [items, shareHiddenIds, cats, photoIds, summaries.length, extra]);
  const entries = useMemo(() => previewEntries(items, shareHiddenIds, cats, photoIds, pool, extra), [items, shareHiddenIds, cats, photoIds, pool, extra]);
  const days = useMemo(() => {
    const m = new Map<string, PreviewEntry[]>();
    for (const e of entries) { const k = dayKey(e.start); m.set(k, [...(m.get(k) ?? []), e]); }
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }, [entries]);
  const toggleHidden = async (e: PreviewEntry) => {
    try {
      await patchOverride(e.id, { shareHidden: !e.excluded });
      await onChanged?.();
    } catch (err) {
      showToast({ body: errorMessage(err), type: 'error', isAutoHide: true });
    }
  };
  const passErr = passcode ? passcodeError(passcode) : null;
  const mdActive = markdown && !passcode;
  const needConfirm = extraOn && !confirmExtra;
  const toggleMarkdown = (v: boolean) => {
    setMarkdown(v);
    if (v && expiry === 'none') setExpiry('7');
  };

  const refresh = () => {
    if (!configured) return;
    setErr(null);
    listShares().then(setShares, (e: Error) => setErr(errorMessage(e)));
    listIndexes().then(setIndexes, (e: Error) => setErr(errorMessage(e)));
  };
  const candidates = useMemo(() => indexCandidates(shares ?? []), [shares]);
  const idxPicked = candidates.filter((c) => !idxOff.has(c.shareId));
  const createIndex = async () => {
    setIdxBusy(true);
    setErr(null);
    try {
      await publishIndex({ title: idxTitle, members: idxPicked.map((c) => c.shareId), ...(idxExpiry !== 'none' ? { expiresAt: Date.now() + Number(idxExpiry) * 86_400_000 } : {}) });
      showToast({ body: 'AI用インデックスを作りました', isAutoHide: true });
      refresh();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setIdxBusy(false);
    }
  };
  const copyIdx = async (id: string) => {
    try {
      await navigator.clipboard.writeText(indexUrl(id));
      setCopiedIdx(id);
      showToast({ body: 'インデックスのURLをコピーしました', isAutoHide: true });
      setTimeout(() => setCopiedIdx(null), 2000);
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };
  const revokeIdx = async (rec: IndexRecord) => {
    setConfirmRevokeIdx(null);
    try {
      await revokeIndex(rec.indexId);
      showToast({ body: 'インデックスを取り消しました', isAutoHide: true });
    } catch (e) {
      setErr(errorMessage(e));
    }
    refresh();
  };
  const fmtShort = (ms: number) => new Date(ms).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  useEffect(() => { if (isOpen) refresh(); }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const publish = async () => {
    if (!data || passErr || needConfirm) return;
    setBusy(true);
    setErr(null);
    setJustPublished(null);
    try {
      const rec = await publishShare(items, overrides, data, {
        title, description: desc, categories: cats, markdown: mdActive, confirmExtra,
        ...(passcode ? { passcode } : {}),
        ...(expiry !== 'none' ? { expiresAt: Date.now() + Number(expiry) * 86_400_000 } : {}),
      });
      setPasscode('');
      setJustPublished(rec);
      refresh();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (shareId: string) => {
    try {
      await navigator.clipboard.writeText(shareViewerUrl(shareId));
      setCopied(shareId);
      showToast({ body: 'リンクをコピーしました', isAutoHide: true });
      setTimeout(() => setCopied(null), 2000);
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };
  const copyMd = async (shareId: string) => {
    try {
      await navigator.clipboard.writeText(shareMarkdownUrl(shareId));
      setCopiedMd(shareId);
      showToast({ body: 'AI用のURLをコピーしました', isAutoHide: true });
      setTimeout(() => setCopiedMd(null), 2000);
    } catch (e) {
      showToast({ body: errorMessage(e), type: 'error', isAutoHide: true });
    }
  };
  const revoke = async (rec: ShareRecord) => {
    setConfirmRevoke(null);
    try {
      await revokeShare(rec.shareId);
      showToast({ body: '共有を取り消しました', isAutoHide: true });
    } catch (e) {
      // The link is revoked even when the stored copy could not be deleted: say so, keep the row for a retry.
      setErr(errorMessage(e));
    }
    refresh();
  };
  const removeRow = async (rec: ShareRecord) => {
    try {
      await deleteShareRecord(rec.shareId);
      showToast({ body: '保存されている内容を削除し、一覧から消しました', isAutoHide: true });
    } catch (e) {
      setErr(errorMessage(e));
    }
    refresh();
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="共有リンク" height="tall">
      <div className="sheet-col" data-testid="tl-share-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="link" size={20} color="accent" />共有リンク</span></Heading>
        <TimelineSyncShare isOpen={isOpen} prefillTitle={reissueTitle} onPrefillUsed={() => setReissueTitle(null)} />
        {!configured ? (
          <Banner status="info" title="この環境ではまだ使えません" description="共有リンクの機能がデプロイされていません。" collapsible={false} />
        ) : (
          <>
            <Heading level={4}>スナップショット共有(旧)</Heading>
            <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-share-legacy-note">
              発行した時点の内容を固定して配る旧方式です。すでに発行したリンクは、移行期間中は従来どおり開けます。自動では新しい共有に変換しません。これからは上の「同期するReadOnly共有(新)」を使うことをお勧めします。
            </Text>
            <Banner
              status="warning"
              title="発行する前に確認してください"
              description={`下で選んだ内容のコピーを、リンクを知っている人なら誰でも見られる形で保存します。パスコードを付けると、リンクだけでは開けなくなります。本当に見せたい相手にだけ渡してください。${hiddenCount ? `「共有に出さない」にした ${hiddenCount} 件は含みません。` : ''}`}
              collapsible={false}
              data-testid="tl-share-notice"
            />
            <Text size="sm" color="secondary" textWrap="pretty">
              発行した時点の内容で固定されます (スナップショット)。あとでメモを直したり写真を消したりしても、発行済みのリンクの内容は変わりません。各項目の詳細から「共有に出さない」を選ぶと、次に発行するリンクにはその項目が入りません (このスマホの表示は変わりません)。
            </Text>
            <Heading level={4}>共有する内容</Heading>
            <div className="sheet-col" data-testid="tl-share-cats">
              {CATEGORY_ORDER.map((k) => (
                <Switch key={k} label={CATEGORY_LABEL[k]} value={cats[k]} onChange={(v) => { setCats((c) => ({ ...c, [k]: v })); if (v && (k === 'history' || k === 'captionText')) setConfirmExtra(false); }} data-testid={`tl-share-cat-${k}`} />
              ))}
            </div>
            {extraOn && (
              <>
                <Banner status="warning" title="このリンクを知っている人は誰でも読めます。会話の相手の発言も含まれます" description="会話の履歴や字幕の全文は、相手の発言や、発表者が話した内容をそのまま含みます。本当に渡してよい場合だけオンにしてください。" collapsible={false} data-testid="tl-share-extra-warning" />
                <CheckboxInput label="内容を確認しました。このリンクを知っている人に、会話の履歴・字幕の全文が読まれることを理解しています" value={confirmExtra} onChange={setConfirmExtra} data-testid="tl-share-extra-confirm" />
              </>
            )}
            <Banner status="info" title={previewText(counts)} description={`共有されないもの: ${NEVER_SHARED}。字幕は、「字幕の全文」を入れない限り要約だけです。メモと「滞在・移動」は、選ぶまで入りません。滞在・移動は位置記録 (GPS) から自動で作られるので、いつどこにいたかが相手に伝わります。`} collapsible={false} data-testid="tl-share-preview" />
            <Heading level={4}>発行される項目の一覧</Heading>
            <Text size="sm" color="secondary" textWrap="pretty">下の一覧が、そのまま相手に見える項目と見出しです。見せたくないものは「共有に出さない」にしてください。</Text>
            <div className="share-pv" data-testid="tl-share-items" role="region" aria-label="発行される項目の一覧" tabIndex={0}>
              {days.length === 0 ? <Text size="sm" color="secondary">共有される項目はありません。</Text> : days.map(([k, list]) => (
                <section key={k} className="share-pv-day" aria-label={fmtDay(k)}>
                  <Text size="sm" weight="bold">{fmtDay(k)}</Text>
                  <ul className="share-pv-list">
                    {list.map((e) => (
                      <li key={`${e.cat}:${e.id}`} className={`share-pv-row${e.excluded ? ' is-excluded' : ''}`} data-testid="tl-share-item" data-cat={e.cat} data-excluded={e.excluded ? '1' : '0'}>
                        {e.photo && data?.blobs.get(e.id) && <PreviewThumb blob={data.blobs.get(e.id)!.thumb} />}
                        <span className="share-pv-main">
                          <Text size="sm" color="secondary">{`${fmtTime(e.start)} ・ ${CATEGORY_SHORT[e.cat]}${e.excluded ? ' ・ 共有しません' : ''}`}</Text>
                          {e.cat !== 'summaries' && <Text size="sm">{e.title}</Text>}
                          <PreviewBody e={e} />
                        </span>
                        <Button label={e.excluded ? '共有に出す' : '共有に出さない'} size="sm" onClick={() => void toggleHidden(e)} data-testid="tl-share-item-toggle" />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            <TextInput label="タイトル (任意)" value={title} onChange={(v) => setTitle(v.slice(0, MAX_TITLE))} placeholder="例: re:Invent 2026 参加レポート" width="100%" data-testid="tl-share-title" />
            <TextArea label="説明 (任意)" value={desc} onChange={(v) => setDesc(v.slice(0, MAX_DESC))} rows={2} width="100%" controlClassName="ta-auto" data-testid="tl-share-desc" />
            <TextInput label="パスコード (任意、6 文字以上)" value={passcode} onChange={setPasscode} width="100%" autoComplete="off" data-testid="tl-share-pass" />
            {passErr && <Text size="sm" color="secondary" data-testid="tl-share-pass-err">{passErr}</Text>}
            <SegmentedControl label="公開期限" layout="fill" value={expiry} onChange={(v) => setExpiry(v as typeof expiry)} data-testid="tl-share-expiry">
              <SegmentedControlItem value="none" label="期限なし" data-testid="tl-share-exp-none" />
              <SegmentedControlItem value="1" label="1日" data-testid="tl-share-exp-1" />
              <SegmentedControlItem value="7" label="7日" data-testid="tl-share-exp-7" />
              <SegmentedControlItem value="30" label="30日" data-testid="tl-share-exp-30" />
            </SegmentedControl>
            <Switch label="AI用 (Markdown) のリンクも作る" value={mdActive} onChange={toggleMarkdown} isDisabled={!!passcode} data-testid="tl-share-md" />
            <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-share-md-hint">
              {passcode ? 'パスコード付きの共有には、AI用 (Markdown) のリンクは付きません (パスコードを URL に入れないため)。' : 'オンにすると、AI に貼って読ませられる URL ができます。期限は 7 日に設定されます (変更できます)。'}
            </Text>
            <Text size="sm" color="secondary" textWrap="pretty">パスコードは発行後に確認できません。控えておいてください。パスコードは相手に別の経路で伝えると安全です。</Text>
            <Button label={busy ? '発行中…' : '今の内容で発行する'} icon={iconEl('link')} variant="primary" isLoading={busy} isDisabled={!!passErr || needConfirm} onClick={() => void publish()} data-testid="tl-share-publish" />
            {err && <Banner status="error" title="処理できませんでした" description={err} collapsible={false} />}
            {justPublished && (
              <Banner
                status="success"
                title="発行しました"
                description={justPublished.hasMd ? `${shareViewerUrl(justPublished.shareId)} (AI用: ${shareMarkdownUrl(justPublished.shareId)})` : shareViewerUrl(justPublished.shareId)}
                collapsible={false}
                data-testid="tl-share-new-url"
              />
            )}

            <Heading level={4}>発行済みのスナップショット共有(旧)</Heading>
            {shares === null ? (
              <Spinner size="sm" label="読み込み中" />
            ) : shares.length === 0 ? (
              <Text size="sm" color="secondary">まだ発行していません。</Text>
            ) : (
              <List hasDividers aria-label="発行済みの共有">
                {shares.map((s) => (
                  <ListItem
                    key={s.shareId}
                    label={new Date(s.createdAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    description={<><Text size="sm" color="secondary">{`${s.state === 'expired' ? '【期限切れ】' : s.state === 'purge-pending' ? '【取り消し済み・保存内容の削除が未完了】' : ''}${s.title ? `${s.title} ・ ` : ''}${s.itemCount} 件・写真 ${s.photoCount} 枚${s.v === 2 ? ` ・ ${s.hasPasscode ? 'パスコードあり' : 'パスコードなし'} ・ 期限: ${s.expiresAt ? new Date(s.expiresAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'なし'} ・ 閲覧 ${s.views ?? 0} 回${s.lastViewedAt ? ` (最終 ${new Date(s.lastViewedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})` : ''}` : ''}`}</Text>{s.state === 'active' && s.v === 2 && (s.hasPasscode ? <Text size="sm" color="secondary" data-testid="tl-share-md-none">AI用 (Markdown) のリンクはありません (パスコード付きの共有には付きません)。</Text> : s.hasMd ? <><Text size="sm" color="secondary" data-testid="tl-share-md-url" className="share-md-url">{shareMarkdownUrl(s.shareId)}</Text><Text size="sm" color="secondary">このURLをAIに貼って『報告書を書いて』と頼みます</Text></> : <Text size="sm" color="secondary" data-testid="tl-share-md-none">AI用 (Markdown) のリンクはありません (発行し直すと付けられます)。</Text>)}{s.state === 'active' && (
                        <span className="row" data-testid="tl-share-actions">
                          <Button label={copied === s.shareId ? 'コピー済' : 'リンクをコピー'} size="sm" icon={iconEl(copied === s.shareId ? 'check' : 'copy')} onClick={() => void copy(s.shareId)} data-testid="tl-share-copy" />
                          {s.hasMd && <Button label={copiedMd === s.shareId ? 'コピー済' : 'AI用URLをコピー'} size="sm" icon={iconEl(copiedMd === s.shareId ? 'check' : 'copy')} onClick={() => void copyMd(s.shareId)} data-testid="tl-share-copy-md" />}
                          <Button label="新しい共有として発行し直す" size="sm" onClick={() => setReissueTitle(s.title ?? '')} data-testid="tl-share-reissue" />
                          <Button label="取り消す" size="sm" variant="destructive" onClick={() => setConfirmRevoke(s)} data-testid="tl-share-revoke" />
                        </span>
                      )}</>}
                    startContent={<AppIcon name="link" size={24} />}
                    endContent={
                      s.state === 'purge-pending' ? (
                        <span className="row"><Button label="削除をやり直す" size="sm" variant="destructive" onClick={() => void revoke(s)} data-testid="tl-share-purge" /></span>
                      ) : s.state === 'expired' ? (
                        <span className="row"><Button label="保存内容を削除" size="sm" variant="destructive" onClick={() => void removeRow(s)} data-testid="tl-share-delete-expired" /></span>
                      ) : undefined
                    }
                    data-testid="tl-share-row"
                  />
                ))}
              </List>
            )}
            <Heading level={4}>AI用インデックス (llms.txt)</Heading>
            <Text size="sm" color="secondary" textWrap="pretty">
              選んだ AI用 (Markdown) の共有を 1 つの URL にまとめ、AI にはこの URL だけを渡せます。ここで選んだ共有だけが載ります。取り消した共有や期限が切れた共有は、自動で消えます。パスコード付きの共有は入れられません。
            </Text>
            <div className="sheet-col" data-testid="tl-idx-form">
              {shares === null ? <Spinner size="sm" label="読み込み中" /> : candidates.length === 0 ? (
                <Text size="sm" color="secondary" data-testid="tl-idx-empty">入れられる共有がありません。「AI用 (Markdown) のリンクも作る」をオンにして、パスコードなしで発行してください。</Text>
              ) : (
                <>
                  <div className="sheet-col" role="group" aria-label="インデックスに入れる共有" data-testid="tl-idx-members">
                    {candidates.map((c) => (
                      <CheckboxInput
                        key={c.shareId}
                        label={`${c.title || '(題名なし)'} ・ 発行 ${fmtShort(c.createdAt)}${c.periodFrom ? ` ・ ${c.periodFrom}${c.periodTo && c.periodTo !== c.periodFrom ? ` から ${c.periodTo}` : ''}` : ''}`}
                        value={!idxOff.has(c.shareId)}
                        onChange={(v) => setIdxOff((o) => { const n = new Set(o); if (v) n.delete(c.shareId); else n.add(c.shareId); return n; })}
                        data-testid="tl-idx-member"
                      />
                    ))}
                  </div>
                  <TextInput label="インデックスの題名 (任意)" value={idxTitle} onChange={(v) => setIdxTitle(v.slice(0, 100))} placeholder={INDEX_DEFAULT_TITLE} width="100%" data-testid="tl-idx-title" />
                  <SegmentedControl label="インデックスの公開期限" layout="fill" value={idxExpiry} onChange={(v) => setIdxExpiry(v as typeof idxExpiry)} data-testid="tl-idx-expiry">
                    <SegmentedControlItem value="none" label="無期限" />
                    <SegmentedControlItem value="7" label="1週間" />
                    <SegmentedControlItem value="30" label="1か月" />
                  </SegmentedControl>
                  <Button label={idxBusy ? '作成中…' : `選んだ ${idxPicked.length} 件でインデックスを作る`} icon={iconEl('link')} variant="primary" isLoading={idxBusy} isDisabled={idxPicked.length === 0} onClick={() => void createIndex()} data-testid="tl-idx-create" />
                </>
              )}
            </div>
            {indexes && indexes.length > 0 && (
              <List hasDividers aria-label="作成済みのインデックス">
                {indexes.map((x) => (
                  <ListItem
                    key={x.indexId}
                    label={x.title}
                    description={<>
                      <Text size="sm" color="secondary">{`${x.expired ? '【期限切れ】' : ''}${x.members.length} 件を選択 ・ 作成 ${fmtShort(x.createdAt)} ・ 期限: ${x.expiresAt ? fmtShort(x.expiresAt) : 'なし'}`}</Text>
                      <Text size="sm" color="secondary" className="share-md-url" data-testid="tl-idx-url">{indexUrl(x.indexId)}</Text>
                      <span className="row">
                        <Button label={copiedIdx === x.indexId ? 'コピー済' : 'インデックスのURLをコピー'} size="sm" icon={iconEl(copiedIdx === x.indexId ? 'check' : 'copy')} onClick={() => void copyIdx(x.indexId)} data-testid="tl-idx-copy" />
                        <Button label="取り消す" size="sm" variant="destructive" onClick={() => setConfirmRevokeIdx(x)} data-testid="tl-idx-revoke" />
                      </span>
                    </>}
                    startContent={<AppIcon name="link" size={24} />}
                    data-testid="tl-idx-row"
                  />
                ))}
              </List>
            )}
          </>
        )}
      </div>
      <AlertDialog
        isOpen={!!confirmRevoke}
        onOpenChange={(o) => !o && setConfirmRevoke(null)}
        title="この共有を取り消しますか?"
        description="このリンクはそれ以上開けなくなり、保存されている内容も削除します。直前の 5 分以内に開かれた一時 URL は、期限 (最長 5 分) まで読める可能性があります。すでに保存や印刷された分は消せません。元に戻せません。"
        actionLabel="取り消す"
        cancelLabel="キャンセル"
        onAction={() => confirmRevoke && void revoke(confirmRevoke)}
      />
      <AlertDialog
        isOpen={!!confirmRevokeIdx}
        onOpenChange={(o) => !o && setConfirmRevokeIdx(null)}
        title="このインデックスを取り消しますか?"
        description="このインデックスの URL は読めなくなります。載っていた共有そのものは取り消されません。元に戻せません。"
        actionLabel="取り消す"
        cancelLabel="キャンセル"
        onAction={() => confirmRevokeIdx && void revokeIdx(confirmRevokeIdx)}
      />
    </BottomSheet>
  );
}
