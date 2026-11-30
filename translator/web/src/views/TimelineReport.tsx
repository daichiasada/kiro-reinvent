import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useToast } from '@astryxdesign/core/Toast';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/aws';
import { formatBytes } from '../lib/history';
import { download, markdownToHtml } from '../lib/report';
import { getCaptionText } from '../lib/oplog/log';
import { buildFacts, type FactOptions, jaDate, validateDraft, type Facts } from '../lib/timeline/aiFacts';
import { generateDraft, DEFAULT_DRAFT_MODEL } from '../lib/timeline/aiReport';
import { logReport, periodOf } from '../lib/oplog/reportLog';
import { capPhotos, exportable, toHtml, toMarkdown, type ExportOptions } from '../lib/timeline/export';
import { exportPhotos, type TimelineData } from '../lib/timeline/load';
import { dayKey } from '../lib/timeline/time';
import type { TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { AppIcon } from './TimelineParts';

interface Props {
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
  items: TimelineItem[];
  data: TimelineData | null;
  /** Days that have at least one item, ascending. */
  days: string[];
}

/** Splits "# Title" off the draft: the title goes to the cover, the rest is the body. */
function splitTitle(md: string, fallback: string): { title: string; body: string } {
  const m = /^\s*#\s+(.+)\n?/.exec(md);
  return m ? { title: m[1].trim(), body: md.slice(m[0].length).trim() } : { title: fallback, body: md.trim() };
}

/** 報告書を作る: choose days, stream an AI draft built from the timeline facts only, check warnings, edit, confirm, export. */
export function TimelineReport({ isOpen, onOpenChange, items, data, days }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [facts, setFacts] = useState<Facts | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [useOps, setUseOps] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const showToast = useToast();

  // Preselect the trip days that have records, once per opening of the sheet.
  const init = useRef(false);
  useEffect(() => {
    if (!isOpen) init.current = false;
    else if (!init.current && days.length) {
      init.current = true;
      setPicked(days.filter((d) => d >= '2026-11-29' && d <= '2026-12-04'));
    }
  }, [isOpen, days]);
  useEffect(() => () => abort.current?.abort(), []);

  const preFacts = useMemo(() => buildFacts(items, picked, { useOps }), [items, picked, useOps]);
  // Warnings follow the text the user is editing, so fixing a wrong line clears its warning.
  const warnings = useMemo(() => (facts && text ? validateDraft(text, facts.text, facts.days) : []), [facts, text]);
  const errors = warnings.filter((w) => w.level === 'error');

  const toggle = (d: string) => setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d].sort()));

  const generate = async () => {
    const ac = new AbortController();
    abort.current = ac;
    setBusy(true);
    setErr(null);
    const opt: FactOptions = { useOps };
    if (useOps) {
      // Saved caption text of the chosen days, read from this device (best effort: a missing text is just left out).
      const captionText: NonNullable<FactOptions['captionText']> = {};
      for (const it of items) {
        const id = it.kind === 'captions' && !it.hidden && picked.includes(dayKey(it.start)) ? it.ops?.[0]?.id : undefined;
        if (!id) continue;
        try {
          const t = await getCaptionText(id);
          if (t?.lines.length) captionText[id] = t.lines.map((l) => ({ en: l.en, ja: l.ja }));
        } catch { /* ignore */ }
      }
      opt.captionText = captionText;
    }
    const f = buildFacts(items, picked, opt);
    setFacts(f);
    setText('');
    setConfirmed(false);
    try {
      const d = await generateDraft(f, 're:Invent 2026 出張報告', setText, ac.signal);
      setText(d.markdown);
      logReport({ op: 'draft', title: 're:Invent 2026 出張報告', template: 'タイムライン下書き (AI)', model: DEFAULT_DRAFT_MODEL, photoCount: f.photoCount, period: periodOf(f.days), chars: d.markdown.length, body: d.markdown });
    } catch (e) {
      if (ac.signal.aborted) showToast({ body: '作成を止めました', isAutoHide: true });
      else setErr(errorMessage(e));
    } finally {
      setBusy(false);
      abort.current = null;
    }
  };

  const exportAs = async (fmt: 'html' | 'md') => {
    setExporting(true);
    setErr(null);
    try {
      const chosen = items.filter((i) => picked.includes(dayKey(i.start)));
      const vis = exportable(chosen);
      const all = data ? await exportPhotos(vis, data.blobs) : {};
      const cap = capPhotos(vis, all);
      const { title, body } = splitTitle(text, '出張報告');
      const o: ExportOptions = { title, zone: 'la', generatedAt: Date.now(), catalogRetrievedAt: data?.catalogRetrievedAt, photos: cap.photos, draft: body, draftHtml: markdownToHtml(body.replace(/^#\s/gm, '## ')) };
      const out = fmt === 'html' ? toHtml(chosen, o) : toMarkdown(chosen, o);
      const blob = new Blob([out], { type: `${fmt === 'html' ? 'text/html' : 'text/markdown'};charset=utf-8` });
      download(blob, `${title.replace(/[\\/:*?"<>|\s]+/g, '_')}.${fmt}`);
      logReport({ op: 'export', title, template: '出張報告', formats: [fmt === 'md' ? 'Markdown' : 'HTML'], photoCount: Object.keys(cap.photos).length, period: periodOf(picked), chars: body.length });
      showToast({ body: `保存しました (${formatBytes(blob.size)})`, isAutoHide: true });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  const hasText = text.trim().length > 0;
  return (
    <BottomSheet isOpen={isOpen} onOpenChange={(o) => { if (!o) abort.current?.abort(); onOpenChange(o); }} label="報告書を作る" height="tall">
      <div className="sheet-col tl-report" data-testid="tl-report-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="sparkles" size={20} color="accent" />報告書を作る</span></Heading>
        <Banner
          status="info"
          title="AI が下書きします"
          description="タイムラインの日時、場所、セッションの題名とコード、あなたのメモだけを AI (Amazon Bedrock) に送ります。写真の画像と座標は送りません。セッションの中身は題名とメモの範囲でしか書けないため、必ず読んで直してください。"
          collapsible={false}
          data-testid="tl-report-notice"
        />
        <Text type="label">対象の日</Text>
        <div className="chips scroll-row" role="group" aria-label="対象の日">
          {days.map((d) => (
            <ToggleButton key={d} label={jaDate(d)} isPressed={picked.includes(d)} isDisabled={busy} onPressedChange={() => toggle(d)} data-testid={`tl-report-day-${d}`} />
          ))}
        </div>
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-report-count">
          {picked.length === 0 ? '日を選んでください' : `${preFacts.itemCount} 件を送ります (写真 ${preFacts.photoCount} 枚は有無のみ)${preFacts.dropped ? `。上限のため ${preFacts.dropped} 件は含みません` : ''}`}
        </Text>
        <ToggleButton label="字幕と操作記録も材料にする" icon={iconEl('history')} isPressed={useOps} isDisabled={busy} onPressedChange={setUseOps} data-testid="tl-report-useops" />
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-report-useops-note">
          {useOps ? '字幕を使った時間、翻訳モードと音声操作の記録、保存した字幕の本文 (音声認識と機械翻訳の結果) も AI に送ります。' : '初期設定はオフです。字幕の本文や操作の記録は AI に送りません。'}
        </Text>
        <div className="chips">
          {busy
            ? <Button label="止める" icon={iconEl('stop')} onClick={() => abort.current?.abort()} data-testid="tl-report-cancel" />
            : <Button label={hasText ? '作り直す' : '下書きを作る'} icon={iconEl('sparkles')} variant="primary" isDisabled={picked.length === 0 || preFacts.itemCount === 0} onClick={() => void generate()} data-testid="tl-report-generate" />}
          {busy && <Spinner size="sm" label="作成中" />}
        </div>
        {err && <Banner status="error" title="下書きを作れませんでした" description={err} collapsible={false} data-testid="tl-report-error" />}

        {hasText && (
          <>
            {!busy && (
              warnings.length === 0
                ? <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-report-ok">記録にない会場、コード、日付、数値は見つかりませんでした。内容は必ず自分で確認してください。</Text>
                : <Banner
                  status={errors.length ? 'warning' : 'info'}
                  title={errors.length ? '記録にない内容が含まれている可能性があります' : '記録に見当たらない数値があります'}
                  description={warnings.map((w) => w.message).join(' / ')}
                  collapsible={false}
                  data-testid="tl-report-warnings"
                />
            )}
            <div className="chips" role="group" aria-label="表示">
              <ToggleButton label="編集" isPressed={!preview} onPressedChange={() => setPreview(false)} data-testid="tl-report-edit" />
              <ToggleButton label="プレビュー" isPressed={preview} onPressedChange={() => setPreview(true)} data-testid="tl-report-preview" />
            </div>
            {preview
              ? <div className="sheet-body md tl-report-md" data-testid="tl-report-md" dangerouslySetInnerHTML={{ __html: markdownToHtml(text) }} />
              : <TextArea label="下書き (Markdown)" value={text} onChange={(v) => { setText(v); setConfirmed(false); }} rows={14} isReadOnly={busy} width="100%" data-testid="tl-report-text" />}
            <Text size="sm" color="secondary" textWrap="pretty">AI による下書きです。「(要確認)」の付いた文は推測なので、事実か確認して直してください。</Text>
            <ToggleButton label="内容を確認した" isPressed={confirmed} isDisabled={busy} onPressedChange={setConfirmed} data-testid="tl-report-confirm" />
            <div className="sheet-actions">
              <Button label="HTML (報告用)" icon={iconEl('download')} variant="primary" isDisabled={!confirmed || busy || exporting} onClick={() => void exportAs('html')} data-testid="tl-report-html" />
              <Button label="Markdown" icon={iconEl('file')} isDisabled={!confirmed || busy || exporting} onClick={() => void exportAs('md')} data-testid="tl-report-md-export" />
              {exporting && <Spinner size="sm" label="作成中" />}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}
