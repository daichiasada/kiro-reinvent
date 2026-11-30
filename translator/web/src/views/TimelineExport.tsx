import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { formatBytes } from '../lib/history';
import { download } from '../lib/report';
import { logReport, periodOf } from '../lib/oplog/reportLog';
import { dayKey } from '../lib/timeline/time';
import {
  MAX_EXPORT_PHOTOS, MAX_IMPORT_BYTES, capPhotos, exportable, parseImport, toHtml, toJson, toMarkdown, type ExportItem, type ExportOptions, type ExportZone,
} from '../lib/timeline/export';
import { exportPhotos, type TimelineData } from '../lib/timeline/load';
import { isOpKind, type TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { AppIcon } from './TimelineParts';

type Format = 'html' | 'md' | 'json';
const MIME: Record<Format, string> = { html: 'text/html', md: 'text/markdown', json: 'application/json' };

interface Props {
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
  items: TimelineItem[];
  /** Null while viewing an imported file. */
  data: TimelineData | null;
  importedPhotos?: Record<string, string>;
  onImport: (items: ExportItem[], photos: Record<string, string>) => void;
}

/** 書き出し: HTML (report), Markdown, JSON, share sheet, and JSON import. */
export function TimelineExport({ isOpen, onOpenChange, items, data, importedPhotos, onImport }: Props) {
  const [zone, setZone] = useState<ExportZone>('la');
  const [title, setTitle] = useState('re:Invent 2026 出張タイムライン');
  const [includeOps, setIncludeOps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const showToast = useToast();
  const visible = exportable(items).filter((i) => !isOpKind(i.kind));
  const opCount = exportable(items).length - visible.length;
  const photoItems = visible.filter((i) => (data ? data.blobs.has(i.id) : !!importedPhotos?.[i.id]));
  const tooMany = photoItems.length > MAX_EXPORT_PHOTOS;

  const build = async (fmt: Format) => {
    const all = data ? await exportPhotos(visible, data.blobs) : (importedPhotos ?? {});
    const cap = capPhotos(visible, all);
    const o: ExportOptions = { title: title.trim() || 'タイムライン', zone, generatedAt: Date.now(), catalogRetrievedAt: data?.catalogRetrievedAt, photos: cap.photos, includeOps };
    const body = fmt === 'html' ? toHtml(items, o) : fmt === 'md' ? toMarkdown(items, o) : toJson(items, o);
    return { body, cap, name: `${o.title.replace(/[\\/:*?"<>|\s]+/g, '_')}.${fmt}` };
  };

  const go = async (fmt: Format, share = false) => {
    setBusy(true);
    setErr(null);
    try {
      const { body, cap, name } = await build(fmt);
      const blob = new Blob([body], { type: `${MIME[fmt]};charset=utf-8` });
      if (share) {
        const file = new File([blob], name, { type: MIME[fmt] });
        if (navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ title, files: [file] });
            return;
          } catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') return;
          }
        }
        showToast({ body: 'この端末では共有を開けないため、ファイルを保存しました', isAutoHide: true });
      }
      download(blob, name);
      logReport({ op: 'export', title: title.trim() || 'タイムライン', template: 'タイムライン書き出し', formats: [{ html: 'HTML', md: 'Markdown', json: 'JSON' }[fmt] ?? fmt], photoCount: Object.keys(cap.photos).length, period: periodOf([...new Set(items.map((i) => dayKey(i.start)))]) });
      showToast({ body: cap.dropped ? `保存しました。写真は上限のため ${cap.dropped} 枚を省きました` : `保存しました (${formatBytes(blob.size)})`, isAutoHide: true });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const pick = async (f?: File) => {
    if (!f) return;
    setErr(null);
    if (f.size > MAX_IMPORT_BYTES) return setErr(`ファイルが大きすぎます (上限 ${MAX_IMPORT_BYTES / 1024 / 1024} MB)`);
    const r = parseImport(await f.text());
    if (!r.ok) return setErr(r.error);
    onImport(r.items, r.photos);
    onOpenChange(false);
    showToast({ body: `${r.items.length} 件を読み込みました (表示のみ${r.oplogCount ? `、操作ログ ${r.oplogCount} 件を含む` : ''})`, isAutoHide: true });
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="書き出しと読み込み" height="tall">
      <div className="sheet-col" data-testid="tl-export-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="share" size={20} color="accent" />書き出し</span></Heading>
        <Banner
          status="warning"
          title="書き出す前に確認してください"
          description="写真と、会場単位の場所 (どのホテル・会場にいたか) が含まれます。座標は含みません。写真に他の参加者が写っている場合は、共有先に配慮してください。会場によっては撮影が禁止されています。"
          collapsible={false}
          data-testid="tl-export-notice"
        />
        <TextInput label="題名" value={title} onChange={setTitle} width="100%" data-testid="tl-export-title" />
        <div className="chips" role="group" aria-label="書き出す時刻">
          <ToggleButton label="ラスベガス時間のみ" isPressed={zone === 'la'} onPressedChange={() => setZone('la')} data-testid="tl-export-la" />
          <ToggleButton label="日本時間も併記" isPressed={zone === 'both'} onPressedChange={() => setZone('both')} data-testid="tl-export-both" />
        </div>
        <ToggleButton label="操作ログを含める" icon={iconEl('history')} isPressed={includeOps} onPressedChange={setIncludeOps} data-testid="tl-export-ops" />
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-export-ops-note">
          {includeOps
            ? `付録「操作ログ」に ${opCount} 件 (字幕、翻訳モード、音声操作、おすすめ、報告書の作成) を載せます。本文とは分けて書き出し、字幕の本文と音声の内容は含みません。`
            : '初期設定はオフです。オンにすると、アプリの使い方の記録を付録として別に載せます。'}
        </Text>
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-export-count">
          {`${visible.length} 件 / 写真 ${photoItems.length} 枚。非表示の項目は含みません。`}
          {tooMany ? ` 写真は ${MAX_EXPORT_PHOTOS} 枚まで (古い順) で、残りは省かれます。` : ''}
        </Text>
        <div className="sheet-actions">
          <Button label="HTML (報告用)" icon={iconEl('download')} variant="primary" isDisabled={busy} onClick={() => void go('html')} data-testid="tl-export-html" />
          <Button label="Markdown" icon={iconEl('file')} isDisabled={busy} onClick={() => void go('md')} data-testid="tl-export-md" />
          <Button label="JSON" icon={iconEl('save')} isDisabled={busy} onClick={() => void go('json')} data-testid="tl-export-json" />
          <Button label="共有" icon={iconEl('share')} isDisabled={busy} onClick={() => void go('html', true)} data-testid="tl-export-share" />
          {busy && <Spinner size="sm" label="作成中" />}
        </div>
        {err && <Banner status="error" title="処理できませんでした" description={err} collapsible={false} data-testid="tl-export-error" />}
        <Heading level={3}><span className="with-icon"><AppIcon name="upload" size={20} color="accent" />JSON を読み込む</span></Heading>
        <Text size="sm" color="secondary" textWrap="pretty">このアプリで書き出した JSON を表示だけします。このスマホのデータは変わりません。</Text>
        <Button label="JSON を選ぶ" icon={iconEl('upload')} isDisabled={busy} onClick={() => fileRef.current?.click()} data-testid="tl-import" />
        <input ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="読み込む JSON" data-testid="tl-import-file" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </BottomSheet>
  );
}
