import { OverlayIconButton, PhotoGalleryProvider, ZoomImage } from '../ui/ZoomFrame';
import { createPortal } from 'react-dom';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../lib/aws';
import {
  createReport, defaultTitle, deleteEntry, deleteReport, getCurrentReportId, getMemoDraft, getReport, listEntries, listReports, newId,
  saveEntry, saveReport, updateEntry, setCurrentReportId, setMemoDraft, type Entry, type Report,
} from '../lib/db';
import { openTab } from '../lib/events';
import { useTranscriber, useWakeLock } from '../lib/hooks';
import { toJpeg } from '../lib/image';
import { hashEntryLater } from '../lib/photoHashStore';
import { readPhotoMeta } from '../lib/exif';
import { insertAt, shouldScrollToEnd } from '../lib/memoInsert';
import { logReport } from '../lib/oplog/reportLog';
import { getConfig } from '../config';
import { download, exportHtml, fileName, generateReport, markdownToHtml, photosOf, shareReport } from '../lib/report';
import type { TranscriptEvent } from '../lib/transcribe';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea as Textarea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Layout, LayoutContent, LayoutPanel } from '@astryxdesign/core/Layout';
import { useDesktop } from '../lib/useDesktop';
import { AppIcon, iconEl } from '../ui/icons';
import { PhotoCropper, RestoreOriginalButton, RotatePhotoButtons } from './PhotoCropper';
import { loadOpen, saveOpen, segments } from '../lib/memoGroup';
import { RotateBatch } from './RotateBatch';
import './talk.css';

/** Voice memos (Japanese) + photos → AI-written trip report. */
export function MemoView() {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [current, setCurrent] = useState<Report | null>(null);
  const desktop = useDesktop();

  const refresh = useCallback(async () => {
    setReports(await listReports());
    const id = getCurrentReportId();
    setCurrent((id && (await getReport(id))) || null);
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const open = (r: Report | null) => {
    setCurrentReportId(r?.id ?? null);
    setCurrent(r);
    if (!r) void refresh();
  };

  if (!reports) return null;
  if (desktop) {
    // Desktop: the reports list stays on the left, the open report (entries, mic, report button) on the right.
    const changed = (r: Report) => { setCurrent(r); setReports((rs) => rs?.map((x) => (x.id === r.id ? r : x)) ?? rs); };
    return (
      <Layout
        start={<LayoutPanel width={380} hasDivider padding={0} label="メモ一覧"><ReportList reports={reports} onOpen={open} selectedId={current?.id} /></LayoutPanel>}
        content={
          <LayoutContent padding={0}>
            {current ? <ReportDetail key={current.id} report={current} onBack={() => open(null)} onChange={changed} /> : (
              <VStack height="100%" align="center" justify="center" padding={6} data-testid="memo-pane-empty"><Text color="secondary" textWrap="balance">左の一覧からメモを選ぶか、「新しいメモを始める」を押してください。</Text></VStack>
            )}
          </LayoutContent>
        }
      />
    );
  }
  return current ? <ReportDetail key={current.id} report={current} onBack={() => open(null)} onChange={setCurrent} /> : <ReportList reports={reports} onOpen={open} />;
}

function ReportList({ reports, onOpen, selectedId }: { reports: Report[]; onOpen: (r: Report) => void; selectedId?: string }) {
  const [counts, setCounts] = useState<Record<string, { text: number; photo: number }>>({});
  useEffect(() => {
    void Promise.all(reports.map(async (r) => {
      const es = await listEntries(r.id);
      return [r.id, { text: es.filter((e) => e.kind === 'text').length, photo: es.filter((e) => e.kind === 'photo').length }] as const;
    })).then((kv) => setCounts(Object.fromEntries(kv)));
  }, [reports]);

  const [fixing, setFixing] = useState(false);
  return (
    <div className="memo">
      {/* Portalled to <body>: on PC a fixed overlay inside the Layout would sit under the side navigation. */}
      {fixing && createPortal(<RotateBatch onClose={() => { setFixing(false); }} />, document.body)}
      <div className="memo-scroll">
        <Button label="新しいメモを始める" icon={iconEl('plus')} variant="primary" width="100%" onClick={async () => onOpen(await createReport())} data-testid="memo-new" />
        <Button label="タイムラインで見る" icon={iconEl('timeline')} width="100%" onClick={() => openTab('timeline')} data-testid="memo-timeline" />
        <Button label="横向きの写真をまとめて直す" icon={iconEl('rotate')} variant="secondary" width="100%" onClick={() => setFixing(true)} data-testid="memo-fix-sideways" />
        {reports.length === 0 && (
          <div className="empty-note">
            <Text textWrap="pretty">セッションや商談ごとにメモを作り、話した内容と写真を記録します。最後に AI が報告書にまとめます。</Text>
            <span className="with-icon note-lock"><AppIcon name="lock" size={16} /><Text color="secondary" textWrap="pretty">データはこのスマホの中だけに保存されます。</Text></span>
          </div>
        )}
        {reports.length > 0 && (
          <List hasDividers aria-label="メモ一覧">
            {reports.map((r) => (
              <ListItem
                key={r.id}
                label={r.title}
                description={
                  new Date(r.updatedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) +
                  (counts[r.id] ? ` ・ メモ ${counts[r.id].text} ・ 写真 ${counts[r.id].photo}` : '')
                }
                startContent={<AppIcon name={r.output ? 'file' : 'notebook'} size={24} />}
                endContent={r.output ? <Badge variant="success" label="レポート済" icon={<AppIcon name="check" size={16} />} /> : undefined}
                isSelected={selectedId === r.id}
                onClick={() => onOpen(r)}
                data-testid="memo-row"
              />
            ))}
          </List>
        )}
      </div>
    </div>
  );
}

function ReportDetail({ report, onBack, onChange }: { report: Report; onBack: () => void; onChange: (r: Report) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  // Restored once on mount (this component remounts per report, key={current.id} in MemoView): a back navigation or
  // a reload while dictating, or right after stopping but before メモに追加, brings the draft back (Issue #2).
  const recovered = useRef(getMemoDraft(report.id));
  const [draft, setDraft] = useState(recovered.current?.text ?? '');
  const [partial, setPartial] = useState(recovered.current?.partial ?? '');
  // Typed-entry mode (Issue #11): shows the draft box without dictating.
  const [textOpen, setTextOpen] = useState(false);
  const [sheet, setSheet] = useState<{ text: string; loading: boolean; error?: string } | null>(null);
  const showToast = useToast();
  useEffect(() => {
    if (recovered.current) showToast({ body: '前回の下書きを復元しました', isAutoHide: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setMemoDraft(report.id, { text: draft, partial, at: Date.now() }), [report.id, draft, partial]);
  const listRef = useRef<HTMLDivElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => setEntries(await listEntries(report.id)), [report.id]);
  useEffect(() => void reload(), [reload]);
  // Scroll down only when an entry was appended at the end; deleting, editing or inserting in the middle keeps the position (Issue #37).
  const seen = useRef<{ lastId?: string; count: number }>({ count: 0 });
  useEffect(() => {
    const lastId = entries[entries.length - 1]?.id;
    if (shouldScrollToEnd(seen.current.lastId, seen.current.count, lastId, entries.length)) {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
    }
    seen.current = { lastId, count: entries.length };
  }, [entries]);
  // Insert a memo after an existing entry (Issue #37).
  const [insertFor, setInsertFor] = useState<string | null>(null);
  const [insertText, setInsertText] = useState('');
  const insertMemo = async (idx: number) => {
    const text = insertText.trim();
    if (!text) return;
    await saveEntry({ id: newId(), reportId: report.id, at: insertAt(entries[idx].at, entries[idx + 1]?.at), kind: 'text', text });
    setInsertFor(null);
    setInsertText('');
    await reload();
  };

  const flash = (msg: string, type: 'info' | 'error' = 'info') => showToast({ body: msg, type, isAutoHide: true });

  // ---- Japanese dictation: finals are appended to the editable draft ----
  const onEvent = useCallback((e: TranscriptEvent) => {
    if (e.partial) return setPartial(e.text);
    setPartial('');
    setDraft((d) => (d ? `${d}${/[。！？!?]$/.test(d) ? '' : '。'}${e.text}` : e.text));
  }, []);
  const t = useTranscriber(onEvent);
  // Photo caption dictation (Issue #12): only one caption mic may be active, and never alongside the main memo mic.
  const [capActive, setCapActive] = useState<string | null>(null);
  const recording = t.state === 'live' || t.state === 'connecting';
  useWakeLock(recording);

  const addText = async (text: string) => {
    if (!text.trim()) return;
    await saveEntry({ id: newId(), reportId: report.id, at: Date.now(), kind: 'text', text: text.trim() });
    setDraft('');
    setTextOpen(false);
    setMemoDraft(report.id, null);
    await reload();
  };

  const toggleRecord = async () => {
    if (!recording) return void t.start('ja-JP');
    t.stop();
    // Commit what was said (plus any unfinished partial) as one memo.
    const text = draft + (partial ? (draft ? '。' : '') + partial : '');
    setPartial('');
    await addText(text);
  };

  // Takes a copy: the <input> is reset right after, which empties its live FileList.
  const addPhotos = async (files: File[]) => {
    if (!files.length) return;
    try {
      for (const f of files) {
        const meta = await readPhotoMeta(f); // before toJpeg: re-encoding drops EXIF
        const photo = await toJpeg(f, 2048, 0.88);
        const id = newId();
        await saveEntry({ id, reportId: report.id, at: f.lastModified || Date.now(), kind: 'photo', photo, ...meta });
        void hashEntryLater(id); // after the save, in the background: the import is not slowed
      }
      await reload();
      flash(`写真を ${files.length} 枚追加しました`);
    } catch (err) {
      flash(errorMessage(err), 'error');
    }
  };

  const [crop, setCrop] = useState<Entry | null>(null);
  const update = async (e: Entry, patch: Partial<Entry>) => {
    await updateEntry(e.id, (cur) => ({ ...cur, ...patch })); // re-read inside the write: `e` may predate a crop
    await reload();
  };
  const remove = async (e: Entry) => {
    if (!confirm(e.kind === 'photo' ? 'この写真を削除しますか?' : 'このメモを削除しますか?')) return;
    await deleteEntry(e.id);
    await reload();
  };

  const rename = async (title: string) => {
    const r = { ...report, title: title.trim() || defaultTitle(new Date(report.createdAt)), updatedAt: Date.now() };
    await saveReport(r);
    onChange(r);
  };

  const removeReport = async () => {
    if (!confirm(`「${report.title}」とメモ・写真をすべて削除しますか? 元に戻せません。`)) return;
    await deleteReport(report.id);
    setMemoDraft(report.id, null);
    onBack();
  };

  const generate = async () => {
    if (recording) await toggleRecord();
    abortRef.current?.abort();
    const ac = (abortRef.current = new AbortController());
    const latest = await listEntries(report.id);
    setSheet({ text: '', loading: true });
    let text = '';
    try {
      await generateReport(report, latest, (d) => setSheet({ text: (text += d), loading: true }), ac.signal);
      const r = { ...report, output: text, updatedAt: Date.now() };
      await saveReport(r);
      logReport({ op: 'memo', reportId: report.id, title: report.title, template: 'メモの報告書', model: getConfig().modelId, photoCount: photosOf(latest).length, chars: text.length });
      onChange(r);
      setSheet({ text, loading: false });
    } catch (err) {
      if (!ac.signal.aborted) setSheet({ text, loading: false, error: errorMessage(err) });
    }
  };

  const output = sheet?.text || report.output || '';
  const photoNo = new Map(photosOf(entries).map((e, i) => [e.id, i + 1]));

  const [openGroups, setOpenGroups] = useState(() => loadOpen(report.id));
  const toggleGroup = (id: string) => setOpenGroups((cur) => { const n = new Set(cur); if (!n.delete(id)) n.add(id); saveOpen(report.id, n); return n; });
  const renderEntry = (e: Entry, idx: number) => (
    <>
          <Card padding={3}>
      <div className={`entry ${e.kind}`} data-testid="memo-entry">
        <div className="entry-head">
          <Text size="sm" color="secondary" hasTabularNumbers>
            {new Date(e.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}
            {e.kind === 'photo' && ` ・ 写真${photoNo.get(e.id)}`}
          </Text>
          <IconButton label="削除" icon={iconEl('trash')} size="sm" variant="ghost" onClick={() => remove(e)} data-testid="memo-entry-delete" />
        </div>
        {e.kind === 'text' ? (
          <EntryField label="メモ" initial={e.text ?? ''} multiline onCommit={(v) => update(e, { text: v })} />
        ) : (
          <>
            <Thumb
              blob={e.photo!}
              actions={
                <>
                  <RestoreOriginalButton id={e.id} refresh={e.rev ?? 0} testId="memo-entry-restore" iconOnly onRestored={() => void reload()} />
                  <RotatePhotoButtons id={e.id} both onRotated={() => void reload()} testId="memo-entry-rotate" />
                  <OverlayIconButton icon="crop" label="トリミング" onClick={() => setCrop(e)} testId="memo-entry-crop" />
                </>
              }
            />
            <CaptionField
              id={e.id}
              initial={e.caption ?? ''}
              activeId={capActive}
              setActiveId={setCapActive}
              mainRecording={recording}
              onCommit={(v) => update(e, { caption: v })}
            />
          </>
        )}
      </div>
    </Card>
    {idx < entries.length - 1 && (insertFor === e.id ? (
      <Card padding={3} variant="teal">
        <div className="entry draft" data-testid="memo-insert-box">
          <Textarea label="挿入するメモ" isLabelHidden value={insertText} onChange={setInsertText} rows={3} placeholder="ここに入れるメモを入力" width="100%" controlClassName="ta-auto" hasAutoFocus />
          <Button label="ここにメモを追加" variant="primary" isDisabled={!insertText.trim()} onClick={() => insertMemo(idx)} data-testid="memo-insert-save" />
          <Button label="キャンセル" variant="ghost" onClick={() => { setInsertFor(null); setInsertText(''); }} data-testid="memo-insert-cancel" />
        </div>
      </Card>
    ) : (
      <Button label="ここにメモを追加" icon={iconEl('plus')} variant="ghost" width="100%" onClick={() => { setInsertFor(e.id); setInsertText(''); }} data-testid="memo-insert" />
    ))}
    </>
  );

  return (
    <div className="memo">
      {crop && (
        <div className="crop-later-overlay" data-testid="memo-crop">
          <PhotoCropper id={crop.id} onDone={(b) => { setCrop(null); if (b) void reload(); }} />
        </div>
      )}
      <header className="memo-head">
        <IconButton label="一覧に戻る" icon={iconEl('back')} onClick={onBack} data-testid="memo-back" />
        <div className="memo-title">
          <TitleField key={report.title} title={report.title} onCommit={rename} />
        </div>
        <IconButton label="レポートを削除" icon={iconEl('trash')} variant="destructive" onClick={removeReport} data-testid="memo-delete-report" />
      </header>

      <div className="memo-scroll" ref={listRef}>
        <PhotoGalleryProvider>
        {entries.length === 0 && !draft && !textOpen && (
          <div className="empty-note">
            <Text textWrap="pretty">下のマイクボタンを押して日本語で話すか、鉛筆ボタンで文字を入力するとメモになります。</Text>
            <Text color="secondary" textWrap="pretty">カメラボタンで写真を撮って添付できます。</Text>
          </div>
        )}
        {segments(entries).map((seg) => seg.kind === 'single' ? (
          <Fragment key={seg.item.id}>{renderEntry(seg.item, seg.idx)}</Fragment>
        ) : (
          <PhotoGroup
            key={seg.items[0].id}
            items={seg.items}
            start={seg.start}
            open={openGroups.has(seg.items[0].id)}
            onToggle={() => toggleGroup(seg.items[0].id)}
            photoNo={photoNo}
            renderEntry={renderEntry}
          />
        ))}
        {(draft || partial || recording || textOpen) && (
          <Card padding={3} variant="teal">
            <div className="entry draft" data-testid="memo-draft">
              <div className="entry-head">
                {recording ? (
                  <Badge variant="error" label="録音中 (話し終えたら停止で保存)" icon={<AppIcon name="mic" size={16} />} />
                ) : (
                  <Text size="sm" color="secondary">下書き</Text>
                )}
              </div>
              <Textarea label="下書き" isLabelHidden value={draft} onChange={setDraft} rows={3} placeholder={textOpen ? "メモを入力" : "話した内容がここに入ります"} width="100%" controlClassName="ta-auto" hasAutoFocus={textOpen} />
              {partial && <Text as="p" color="accent" className="partial-text">{partial}</Text>}
              {!recording && draft && <Button label="メモに追加" variant="primary" onClick={() => addText(draft)} data-testid="memo-add-draft" />}
              {!recording && !draft && textOpen && <Button label="閉じる" variant="ghost" onClick={() => setTextOpen(false)} data-testid="memo-text-close" />}
            </div>
          </Card>
        )}
        </PhotoGalleryProvider>
      </div>

      {t.error && t.state === 'error' && (
        <div className="floating-note"><Banner status="error" title="音声入力でエラーが起きました" description={t.error} collapsible={false} /></div>
      )}

      <div className="memo-actions">
        <IconButton label="写真を撮る" icon={iconEl('camera')} onClick={() => cameraInput.current?.click()} data-testid="memo-camera" />
        <IconButton label="ギャラリーから追加" icon={iconEl('image')} onClick={() => galleryInput.current?.click()} data-testid="memo-gallery" />
        <IconButton label="テキストで入力" icon={iconEl('edit')} isDisabled={recording} onClick={() => setTextOpen(true)} data-testid="memo-text" />
        <button className={`mic ${recording ? 'live' : ''}`} disabled={!!capActive} style={{ ['--level' as string]: t.level }} onClick={toggleRecord} aria-pressed={recording} data-testid="memo-mic">
          <span className="mic-ring" />
          <span className="mic-icon">{t.state === 'connecting' ? <Spinner size="md" shade="inherit" /> : <AppIcon name={recording ? 'stop' : 'mic'} size={24} />}</span>
          <span className="mic-label">{recording ? '保存' : '話してメモ'}</span>
        </button>
        <Button label="レポート" icon={iconEl('sparkles')} variant="primary" onClick={output && !sheet ? () => setSheet({ text: output, loading: false }) : generate} isDisabled={!entries.length && !draft} data-testid="memo-report" />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void addPhotos(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        <input ref={galleryInput} type="file" accept="image/*" multiple hidden onChange={(e) => { void addPhotos(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      </div>

      <BottomSheet
        isOpen={!!sheet}
        onOpenChange={(o) => { if (!o) { abortRef.current?.abort(); setSheet(null); } }}
        label="レポート"
        height="tall"
      >
        {sheet && (
          <div className="sheet-col" data-testid="memo-sheet">
            <div className="sheet-head">
              <Heading level={3}><span className="with-icon"><AppIcon name="sparkles" size={20} color="accent" />レポート</span></Heading>
              {sheet.loading && <Spinner size="sm" />}
            </div>
            {!sheet.loading && sheet.text && (
              <div className="sheet-actions">
                <Button label="共有" icon={iconEl('share')} variant="primary" onClick={async () => flash((await shareReport(report, entries, sheet.text)) === 'copied' ? 'クリップボードにコピーしました' : '共有しました')} data-testid="memo-share" />
                <Button label="HTML保存" icon={iconEl('download')} onClick={async () => download(await exportHtml(report, entries, sheet.text), fileName(report, 'html'))} data-testid="memo-save-html" />
                <Button label="コピー" icon={iconEl('copy')} onClick={async () => { await navigator.clipboard.writeText(sheet.text); flash('コピーしました'); }} data-testid="memo-copy" />
                <Button label="作り直す" icon={iconEl('refresh')} onClick={generate} data-testid="memo-regenerate" />
              </div>
            )}
            {sheet.error && <Banner status="error" title="レポートを作成できませんでした" description={sheet.error} collapsible={false} />}
            <div className="sheet-body md" dangerouslySetInnerHTML={{ __html: markdownToHtml(sheet.text) || '<p>作成中…</p>' }} />
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

/** Report title: edits locally and commits on blur, like the previous uncontrolled input. */
function TitleField({ title, onCommit }: { title: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(title);
  return <TextInput label="レポート名" isLabelHidden width="100%" value={v} onChange={setV} onBlur={() => onCommit(v)} data-testid="memo-title" />;
}

/** Entry text or caption: edits locally and saves on blur only when changed. */
function EntryField({ label, initial, placeholder, multiline, onCommit }: { label: string; initial: string; placeholder?: string; multiline?: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const commit = () => v !== initial && onCommit(v);
  return multiline ? (
    <Textarea label={label} isLabelHidden value={v} onChange={setV} onBlur={commit} rows={Math.min(8, Math.ceil(initial.length / 22) + 1)} width="100%" controlClassName="ta-auto" />
  ) : (
    <TextInput label={label} isLabelHidden value={v} onChange={setV} onBlur={commit} placeholder={placeholder} width="100%" />
  );
}

/** Photo caption with a mic button: dictated sentences are appended to the caption and saved. */
function CaptionField({ id, initial, activeId, setActiveId, mainRecording, onCommit }: { id: string; initial: string; activeId: string | null; setActiveId: (v: string | null) => void; mainRecording: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const [partial, setPartial] = useState('');
  const vRef = useRef(v);
  vRef.current = v;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const savedRef = useRef(initial);
  const save = (text: string) => {
    if (text !== savedRef.current) {
      savedRef.current = text;
      commitRef.current(text);
    }
  };
  const onEvent = useCallback((e: TranscriptEvent) => {
    if (e.partial) return setPartial(e.text);
    setPartial('');
    const cur = vRef.current;
    const next = cur ? `${cur}${/[。！？!?]$/.test(cur) ? '' : '。'}${e.text}` : e.text;
    vRef.current = next;
    setV(next);
  }, []);
  const t = useTranscriber(onEvent);
  const mine = t.state === 'live' || t.state === 'connecting';
  useWakeLock(mine);
  useEffect(() => {
    if (t.state === 'error') setActiveId(null);
  }, [t.state, setActiveId]);
  useEffect(() => () => t.stop(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = () => {
    if (!mine) {
      setActiveId(id);
      return void t.start('ja-JP');
    }
    t.stop();
    setActiveId(null);
    const text = vRef.current + (partial ? (vRef.current ? '。' : '') + partial : '');
    setPartial('');
    setV(text);
    save(text);
  };
  return (
    <div className="caption-row">
      <TextInput
        label="写真の説明"
        isLabelHidden
        value={mine && partial ? `${v}${v ? ' ' : ''}${partial}` : v}
        onChange={setV}
        onBlur={() => !mine && save(v)}
        placeholder={mine ? '話してください…' : '説明を追加 (任意)'}
        width="100%"
        isReadOnly={mine}
      />
      <IconButton
        label={mine ? '音声入力を終了' : '音声で説明を入力'}
        icon={iconEl(mine ? 'stop' : 'mic')}
        size="sm"
        variant={mine ? 'primary' : 'ghost'}
        isDisabled={mainRecording || (!!activeId && activeId !== id)}
        onClick={toggle}
        data-testid="caption-mic"
      />
    </div>
  );
}

function Thumb({ blob, actions }: { blob: Blob; actions: ReactNode }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? <ZoomImage className="entry-photo" src={url} alt="メモの写真" actions={actions} /> : null;
}

/** A run of consecutive photos as one compact card: a thumbnail grid; tap a thumbnail to edit that photo, or expand all. */
function PhotoGroup({ items, start, open, onToggle, photoNo, renderEntry }: {
  items: Entry[]; start: number; open: boolean; onToggle: () => void; photoNo: Map<string, number>; renderEntry: (e: Entry, idx: number) => ReactNode;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const selected = open ? undefined : items.find((x) => x.id === sel);
  const first = photoNo.get(items[0].id), last = photoNo.get(items[items.length - 1].id);
  return (
    <div className="photo-group" data-testid="memo-group">
      <Card padding={3}>
        <div className="entry">
          <div className="entry-head">
            <Text size="sm" color="secondary" hasTabularNumbers>写真{first}〜{last} ・ {items.length}枚</Text>
            <Button label={open ? 'まとめる' : '展開'} size="sm" variant="secondary" onClick={onToggle} data-testid="memo-group-toggle" />
          </div>
          {!open && (
            <div className="group-grid" role="list" data-testid="memo-group-grid">
              {items.map((x) => (
                <GroupThumb key={x.id + (x.rev ?? 0)} entry={x} no={photoNo.get(x.id) ?? 0} selected={sel === x.id} onPick={() => setSel(sel === x.id ? null : x.id)} />
              ))}
            </div>
          )}
        </div>
      </Card>
      {open ? items.map((x, i) => <Fragment key={x.id}>{renderEntry(x, start + i)}</Fragment>) : selected && renderEntry(selected, start + items.indexOf(selected))}
    </div>
  );
}

function GroupThumb({ entry, no, selected, onPick }: { entry: Entry; no: number; selected: boolean; onPick: () => void }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const u = URL.createObjectURL(entry.photo!);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [entry.photo]);
  return (
    <button type="button" role="listitem" className={`group-thumb${selected ? ' sel' : ''}`} aria-pressed={selected} aria-label={`写真${no}を開く${entry.caption ? `: ${entry.caption}` : ''}`} onClick={onPick} data-testid="memo-group-thumb">
      {url && <img src={url} alt="" loading="lazy" decoding="async" />}
    </button>
  );
}
