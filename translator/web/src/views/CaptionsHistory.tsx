import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useState } from 'react';
import { run, type Entry } from '../lib/db';
import { when } from '../lib/history';
import { getCaptionText, listOps, whenIdle } from '../lib/oplog/log';
import type { CaptionLine, CaptionsData, OpRecord } from '../lib/oplog/types';
import { AppIcon, iconEl } from '../ui/icons';
import { OverlayIconButton, ZoomImage } from '../ui/ZoomFrame';
import { SplitPane } from '../ui/SplitPane';
import { useDesktop } from '../lib/useDesktop';
import { NextSessions } from './NextSessions';
import { PhotoCropper, RestoreOriginalButton, RotatePhotoButtons } from './PhotoCropper';
import { SummaryPanel } from './CaptionSummary';
import { CaptionsRunView } from './CaptionsRunView';
import { RunSessionLink } from './RunSessionLink';

/** One past captions run: the op-log record plus its saved lines (undefined = switch was off, or the text was pruned). */
interface Run { rec: OpRecord; lines: CaptionLine[] }

const minutes = (rec: OpRecord) => Math.max(1, Math.round((Math.max(rec.end ?? rec.updatedAt, rec.at) - rec.at) / 60000));
const dataOf = (rec: OpRecord) => rec.data as unknown as CaptionsData;

/** Pure: the text copied from a run (Japanese, then English, a blank line between lines). Same shape as the live コピー. */
export const runText = (lines: CaptionLine[]) => lines.map((l) => `${l.ja}\n${l.en}`).join('\n\n');

/** Issue #30: the run on the captions screen right now (or the one that just stopped), summarized from what has been heard so far. */
export interface LiveRun { id: string; at: number; getLines: () => CaptionLine[] }

/** Issue #22: 過去の字幕. Read-only view of the captions runs already kept in the operation log (and their photos). */
export function CaptionsHistory(props: { isOpen: boolean; onOpenChange: (o: boolean) => void; openRun?: { id: string; next: boolean } | null; live?: LiveRun }) {
  const desktop = useDesktop();
  const [openId, setOpenId] = useState<string | null>(null);
  const [startNext, setStartNext] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  // Each opening remounts the list so a run saved a moment ago shows up (the sheet stays mounted while closed).
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (props.isOpen) {
      // Issue #28: the captions screen can open one run straight at 次のセッション (after the captions stop).
      setOpenId(props.openRun?.id ?? null);
      setStartNext(!!props.openRun?.next);
      setLiveOpen(false);
      setOpened((n) => n + 1);
    }
  }, [props.isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <BottomSheet isOpen={props.isOpen} onOpenChange={props.onOpenChange} label="過去の字幕" height="tall">
      {props.isOpen && (liveOpen && props.live ? (
        <LiveSummary live={props.live} onBack={() => setLiveOpen(false)} />
      ) : desktop ? (
        <SplitPane
          testId="cap-hist-split"
          listLabel="過去の字幕の一覧"
          placeholder="左の一覧から字幕を選ぶと、ここに本文が出ます。"
          list={<RunList key={opened} selectedId={openId ?? undefined} onOpen={(id) => { setStartNext(false); setOpenId(id); }} onLive={props.live && props.live.getLines().length ? () => setLiveOpen(true) : undefined} />}
          detail={openId ? <RunDetail key={openId} id={openId} startNext={startNext} onBack={() => { setOpenId(null); setStartNext(false); }} /> : null}
        />
      ) : openId ? (
        <RunDetail key={openId} id={openId} startNext={startNext} onBack={() => { setOpenId(null); setStartNext(false); }} />
      ) : (
        <RunList key={opened} onOpen={setOpenId} onLive={props.live && props.live.getLines().length ? () => setLiveOpen(true) : undefined} />
      ))}
    </BottomSheet>
  );
}

function LiveSummary({ live, onBack }: { live: LiveRun; onBack: () => void }) {
  return (
    <div className="sheet-col" data-testid="cap-live-sum">
      <div className="sheet-head">
        <span className="with-icon">
          <IconButton label="一覧に戻る" icon={iconEl('back')} onClick={onBack} data-testid="cap-live-sum-back" />
          <Heading level={3}>いまの字幕を要約</Heading>
        </span>
      </div>
      <SummaryPanel runId={live.id} runAt={live.at} getLines={live.getLines} />
    </div>
  );
}

function RunList({ onOpen, onLive, selectedId }: { onOpen: (id: string) => void; onLive?: () => void; selectedId?: string }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const ops = (await listOps()).filter((r) => r.kind === 'captions' && (dataOf(r).lines > 0 || dataOf(r).photoIds?.length)).sort((a, b) => b.at - a.at);
      const out = await Promise.all(ops.map(async (rec) => ({ rec, lines: (await getCaptionText(rec.id).catch(() => undefined))?.lines ?? [] })));
      if (alive) setRuns(out);
    })().catch(() => alive && (setFailed(true), setRuns([])));
    return () => { alive = false; };
  }, []);
  return (
    <div className="sheet-col" data-testid="cap-hist">
      <div className="sheet-head">
        <Heading level={3}><span className="with-icon"><AppIcon name="history" size={20} color="accent" />過去の字幕</span></Heading>
      </div>
      <span className="with-icon note-lock">
        <AppIcon name="lock" size={16} />
        <Text size="sm" color="secondary" textWrap="pretty">字幕を止めるたびに、このスマホの中に本文を残しています (音声は保存しません)。新しい順です。</Text>
      </span>
      {onLive && (
        <Button label="いまの字幕を要約" icon={iconEl('sparkles')} variant="secondary" onClick={onLive} data-testid="cap-live-sum-open" />
      )}
      {!runs && <Spinner label="読み込み中" />}
      {runs?.length === 0 && (
        <div className="empty-note" data-testid="cap-hist-empty">
          <Text color="secondary" textWrap="balance">{failed ? '読み込めませんでした。' : '保存された字幕はまだありません。字幕を開始して止めると、ここに残ります。'}</Text>
        </div>
      )}
      {!!runs?.length && (
        <List hasDividers aria-label="保存した字幕">
          {runs.map(({ rec, lines }) => {
            const d = dataOf(rec);
            const first = lines[0]?.ja || lines[0]?.en;
            return (
              <ListItem
                key={rec.id}
                label={when(rec.at)}
                description={[`${minutes(rec)}分`, `${d.lines} 行`, d.photoIds?.length ? `写真 ${d.photoIds.length} 枚` : '', first ?? (d.textSaved ? '' : '本文は保存されていません')].filter(Boolean).join(' ・ ')}
                startContent={<AppIcon name="captions" size={24} />}
                isSelected={selectedId === rec.id}
                onClick={() => onOpen(rec.id)}
                data-testid="cap-hist-run"
              />
            );
          })}
        </List>
      )}
    </div>
  );
}

function RunDetail({ id, onBack, startNext }: { id: string; onBack: () => void; startNext?: boolean }) {
  const [next, setNext] = useState(!!startNext);
  const [rec, setRec] = useState<OpRecord | null>(null);
  const [lines, setLines] = useState<CaptionLine[] | null>(null);
  const [photos, setPhotos] = useState<{ id: string; at: number; url: string; blob: Blob }[]>([]);
  const [copied, setCopied] = useState(false);
  const [crop, setCrop] = useState<{ id: string } | null>(null);
  const [reloaded, setReloaded] = useState(0);
  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    void (async () => {
      await whenIdle(); // a run that stopped a moment ago may still be in the write queue
      const r = (await listOps()).find((o) => o.id === id) ?? null;
      const t = await getCaptionText(id).catch(() => undefined);
      const ph: { id: string; at: number; url: string; blob: Blob }[] = [];
      for (const pid of r ? dataOf(r).photoIds ?? [] : []) {
        const e = await run<Entry | undefined>('entries', 'readonly', (s) => s.get(pid)).catch(() => undefined);
        if (e?.photo) { const url = URL.createObjectURL(e.photo); urls.push(url); ph.push({ id: pid, at: e.at, url, blob: e.photo }); }
      }
      if (!alive) return;
      setRec(r);
      setLines(t?.lines ?? []);
      setPhotos(ph);
    })().catch(() => alive && setLines([]));
    return () => { alive = false; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [id, reloaded]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(runText(lines ?? []));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: nothing to do */ }
  };
  const d = rec ? dataOf(rec) : null;
  if (next && rec && lines) {
    return <NextSessions rec={rec} lines={lines} onBack={() => setNext(false)} />;
  }
  if (crop) {
    return (
      <div className="crop-in-sheet" data-testid="cap-hist-crop">
        <PhotoCropper id={crop.id} onDone={(b) => { setCrop(null); if (b) setReloaded((n) => n + 1); }} />
      </div>
    );
  }
  return (
    <div className="sheet-col" data-testid="cap-hist-detail">
      <div className="sheet-head">
        <span className="with-icon">
          <IconButton label="一覧に戻る" icon={iconEl('back')} onClick={onBack} data-testid="cap-hist-back" />
          <Heading level={3}>{rec ? when(rec.at) : '読み込み中'}</Heading>
        </span>
      </div>
      {rec && d && <Text size="sm" color="secondary">{`${minutes(rec)}分 ・ ${d.lines} 行${rec.recovered ? ' ・ 途中で中断' : ''}${lines && lines.length < d.lines ? ` ・ 保存されているのは新しい ${lines.length} 行` : ''}`}</Text>}
      {rec && <RunSessionLink runId={id} start={rec.at} end={Math.max(rec.end ?? rec.updatedAt, rec.at)} />}
      {!lines && <Spinner label="読み込み中" />}
      {!!lines?.length && rec && <SummaryPanel runId={id} runAt={rec.at} getLines={() => lines} />}
      {!!lines?.length && (
        <div className="sheet-actions">
          <Button label={copied ? 'コピー済' : 'コピー'} icon={iconEl(copied ? 'check' : 'copy')} onClick={() => void copy()} data-testid="cap-hist-copy" />
          <Button label="次のセッションを探す" icon={iconEl('sparkles')} variant="primary" onClick={() => setNext(true)} data-testid="cap-hist-next" />
        </div>
      )}
      {!!lines?.length && <Text size="xsm" color="secondary" textWrap="pretty">「次のセッションを探す」は、この字幕の英語の一部とセッション候補を AI (Bedrock) に送り、基調講演などで話された内容に合うセッションを選びます。</Text>}
      {lines && lines.length === 0 && (
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="cap-hist-notext">字幕の本文は保存されていません (データ管理で本文の保存を切り替えられます)。</Text>
      )}
      {lines && (photos.length > 0 || lines.length > 0) && (
        <CaptionsRunView
          lines={lines}
          ids={{ photos: 'cap-hist-photos', lines: 'cap-hist-lines', line: 'cap-hist-line' }}
          photos={photos.map((p, i) => ({
            id: p.id,
            at: p.at,
            node: (active) => (
              <span className="cap-hist-photo-box">
                <ZoomImage
                  className="cap-hist-photo"
                  src={p.url}
                  alt={`字幕中の写真 ${i + 1}`}
                  hitTestId={active ? 'zoom-open' : 'zoom-open-hidden'}
                  actions={active ? (
                    <>
                      <RestoreOriginalButton id={p.id} refresh={reloaded} testId="cap-hist-restore-btn" iconOnly onRestored={() => setReloaded((n) => n + 1)} />
                      <RotatePhotoButtons id={p.id} onRotated={() => setReloaded((n) => n + 1)} testId="cap-hist-rotate-btn" />
                      <OverlayIconButton icon="crop" label="トリミング" onClick={() => setCrop({ id: p.id })} testId="cap-hist-crop-btn" />
                    </>
                  ) : undefined}
                />
              </span>
            ),
          }))}
        />
      )}
    </div>
  );
}
