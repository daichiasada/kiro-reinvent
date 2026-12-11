import { RunSessionLink } from './RunSessionLink';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Fragment, useEffect, useState } from 'react';
import { run } from '../lib/db';
import { openTab } from '../lib/events';
import { minutesOf } from '../lib/oplog/group';
import { readSummary } from '../lib/captionSummary';
import { SummaryBody } from './CaptionSummary';
import { getCaptionText } from '../lib/oplog/log';
import type { AnnounceData, CaptionLine, CaptionSummary, CaptionText, CaptionsData, RecoData, ReportData, TranslateData, VoiceData } from '../lib/oplog/types';
import { fmtTime } from '../lib/timeline/time';
import type { TimelineItem } from '../lib/timeline/types';
import { iconEl } from '../ui/icons';
import { CaptionsRunView } from './CaptionsRunView';
import { ZoomPhoto, type PhotoSource } from './TimelineParts';

const SPEED: Record<string, string> = { fast: '速さ優先', balanced: 'バランス', accurate: '正確さ優先' };
const RESULT: Record<string, string> = { executed: '実行した', asked: '聞き返した', cancelled: '取り消した', failed: 'できなかった' };
const OP_LABEL: Record<ReportData['op'], string> = { memo: 'メモの報告書', draft: 'タイムラインの AI 下書き', export: '書き出し' };

const Facts = ({ rows }: { rows: [string, string | undefined][] }) => (
  <dl className="tl-facts" data-testid="tl-op-facts">
    {rows.filter((r): r is [string, string] => !!r[1]).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
  </dl>
);

/** Detail of an operation-log item: what was done, the saved text where there is some, and a way back to the screen. */
/** `photoOf` and `atOf` give a linked photo item's thumbnail and shutter time (Issue #38: the captions detail shows them beside the lines). */
export interface OpPhotos { photoOf?: (id: string) => PhotoSource | undefined; atOf?: (id: string) => number | undefined }

/** Read-only share: the caption text and summary come from the share, not from this device. The device-only parts (session link, 字幕を開く) are not drawn. */
export interface SharedCaption { lines: CaptionLine[]; summary?: CaptionSummary }

export function OpDetail({ item, onOpen, onChanged, photoOf, atOf, sharedCaption }: { item: TimelineItem; onOpen?: (id: string) => void; onChanged?: () => void | Promise<void>; sharedCaption?: SharedCaption } & OpPhotos) {
  const r = item.ops?.[0];
  const showToast = useToast();
  const dur = `${minutesOf(item.end - item.start)} 分`;
  // The share carries no operation record: a captions run is drawn from its shared text, and nothing else has a detail.
  if (sharedCaption && item.kind === 'captions') return <CaptionsBody item={item} id={item.id} dur={dur} recovered={false} onOpen={onOpen} photoOf={photoOf} atOf={atOf} shared={sharedCaption} />;
  if (!r) return null;
  if (item.kind === 'captions') return <CaptionsBody item={item} d={r.data as unknown as CaptionsData} id={r.id} dur={dur} recovered={!!r.recovered} onOpen={onOpen} onChanged={onChanged} photoOf={photoOf} atOf={atOf} />;
  if (item.kind === 'announce') return <AnnounceBody item={item} d={r.data as unknown as AnnounceData} id={r.id} recovered={!!r.recovered} />;
  if (item.kind === 'translate') {
    const d = r.data as unknown as TranslateData;
    return (
      <section className="tl-section" data-testid="tl-op-translate">
        <Facts rows={[['時間', dur], ['速さ', SPEED[d.speed] ?? d.speed], ['イヤホン', d.earphone ? 'あり' : 'なし'], ['相手の発言', `${d.heard} 行`], ['自分の返事', `${d.replies} 件 (英語とカタカナ)`], ['終わり方', r.recovered ? '途中で中断' : d.reason === 'idle' ? '英語が聞こえず自動停止' : d.reason === 'error' ? '接続エラー' : '手動で停止']]} />
        <Text size="sm" color="secondary" textWrap="pretty">会話の本文は「会話」の履歴に残っています。タイムラインには同じ内容を二重に出しません。</Text>
        <Button label="会話の履歴を開く" icon={iconEl('chat')} onClick={() => openTab('conv')} data-testid="tl-op-open-conv" />
      </section>
    );
  }
  if (item.kind === 'voice') {
    return (
      <section className="tl-section" data-testid="tl-op-voice">
        <Heading level={4}>{`操作 ${item.ops!.length} 件`}</Heading>
        {item.ops!.map((o) => {
          const d = o.data as unknown as VoiceData;
          return (
            <div className="tl-opcmd" key={o.id} data-testid="tl-op-cmd">
              <Text size="sm" color="secondary" hasTabularNumbers>{`${fmtTime(o.at)} ${d.actionLabel} / ${RESULT[d.result] ?? d.result}`}</Text>
              <Text textWrap="pretty">{`「${d.heard}」`}</Text>
              {d.reply && <Text size="sm" color="secondary" textWrap="pretty">{`返事: ${d.reply}`}</Text>}
            </div>
          );
        })}
        {item.links?.map((id) => <Button key={id} label="保存したメモを開く" icon={iconEl('notebook')} onClick={() => onOpen?.(id)} data-testid="tl-op-open-memo" />)}
        <Text size="sm" color="secondary" textWrap="pretty">音声は保存していません。聞き取った文字だけを、このスマホの中に残しています。</Text>
      </section>
    );
  }
  if (item.kind === 'reco' && (r.data as unknown as RecoData).src === 'captions') {
    // Issue #28: suggestions made from a captions run. The list itself is not kept; the plans the user added are in イベント.
    const d = r.data as unknown as RecoData;
    return (
      <section className="tl-section" data-testid="tl-op-next">
        <Facts rows={[['もとの字幕', d.captionsAt ? fmtTime(d.captionsAt) : undefined], ['基調講演', d.keynote], ['方法', d.ai ? 'AI' : 'ルールのみ (AI が使えなかったため)'], ['字幕の話題', d.interest || undefined], ['候補', `${d.cands} 件`], ['表示', `${d.adopted} 件`], ['モデル', d.model]]} />
        {d.titles.length > 0 && (
          <>
            <Heading level={4}>提案したセッション (上位)</Heading>
            <ol className="tl-oplist">{d.titles.map((t) => <li key={t}><Text size="sm" textWrap="pretty">{t}</Text></li>)}</ol>
          </>
        )}
        <Button label="イベントで予定を見る" icon={iconEl('ticket')} onClick={() => openTab('events')} data-testid="tl-op-open-events" />
      </section>
    );
  }
  if (item.kind === 'reco') {
    const d = r.data as unknown as RecoData;
    const open = async () => {
      const all = await run<{ generatedAt: number }[]>('recoAi', 'readonly', (s) => s.getAll()).catch(() => []);
      if (all.some((p) => p.generatedAt === d.generatedAt)) openTab('events');
      else showToast({ body: 'このおすすめの保存は残っていません (新しい 20 件だけ保存しています)', isAutoHide: true });
    };
    return (
      <section className="tl-section" data-testid="tl-op-reco">
        <Facts rows={[['対象の日', d.day], ['方法', d.ai ? 'AI' : 'ルールのみ (AI が使えなかったため)'], ['関心', d.interest || undefined], ['候補', `${d.cands} 件`], ['採用', d.ai ? `${d.adopted} 件` : undefined], ['モデル', d.model], ['注記', r.id.startsWith('bf:') ? '保存されていたプランから復元 (関心と候補名は残っていません)' : undefined]]} />
        {d.titles.length > 0 && (
          <>
            <Heading level={4}>上位の候補</Heading>
            <ol className="tl-oplist">{d.titles.map((t) => <li key={t}><Text size="sm" textWrap="pretty">{t}</Text></li>)}</ol>
          </>
        )}
        <Button label="おすすめを開く" icon={iconEl('sparkles')} onClick={() => void open()} data-testid="tl-op-open-reco" />
      </section>
    );
  }
  const d = r.data as unknown as ReportData;
  return (
    <section className="tl-section" data-testid="tl-op-report">
      <Facts rows={[['種類', OP_LABEL[d.op]], ['題名', d.title], ['様式', d.template], ['期間', d.period ? (d.period.from === d.period.to ? d.period.from : `${d.period.from} から ${d.period.to}`) : undefined], ['モデル', d.model], ['形式', d.formats?.join(' / ')], ['写真', `${d.photoCount} 枚`], ['文字数', d.chars ? `${d.chars} 字` : undefined], ['注記', r.approx ? '時刻は報告書の最終更新です (作成時刻の目安)' : undefined]]} />
      {d.body && <Text textWrap="pretty" className="tl-opbody" data-testid="tl-op-body">{d.body}</Text>}
      {d.op === 'memo' && <Button label="メモで報告書を開く" icon={iconEl('notebook')} onClick={() => openTab('memo')} data-testid="tl-op-open-memo-report" />}
      {d.op !== 'memo' && <Text size="sm" color="secondary" textWrap="pretty">{d.body ? '下書きの本文を端末内に残しています。操作の記録を消すと一緒に消えます。' : '書き出したファイルは端末に残りません。'}</Text>}
    </section>
  );
}

function CaptionsBody({ item, d, id, dur, recovered, onOpen, onChanged, photoOf, atOf, shared }: { item: TimelineItem; d?: CaptionsData; id: string; dur: string; recovered: boolean; onOpen?: (id: string) => void; onChanged?: () => void | Promise<void>; shared?: SharedCaption } & OpPhotos) {
  const [text, setText] = useState<CaptionText | null | undefined>(shared ? { id, at: item.start, lines: shared.lines, bytes: 0, summary: shared.summary } : undefined);
  useEffect(() => {
    if (shared) return;
    let alive = true;
    void getCaptionText(id).then((t) => alive && setText(t ?? null), () => alive && setText(null));
    return () => { alive = false; };
  }, [id, shared]);
  const runPhotos = (item.links ?? []).flatMap((lid) => {
    const src = photoOf?.(lid);
    const at = atOf?.(lid);
    return src && at !== undefined ? [{ id: lid, at, node: (active: boolean) => <ZoomPhoto src={src} alt={`${fmtTime(at)} の写真`} className="cap-run-img" fullOnMount={active} hitTestId={active ? 'zoom-open' : 'zoom-open-hidden'} /> }] : [];
  });
  return (
    <section className="tl-section" data-testid="tl-op-captions">
      {/* The share cannot say whether the AR camera was used or how the run ended, so those rows are left out there. */}
      <Facts rows={[['時間', dur], ['字幕の行数', d ? `${d.lines} 行` : shared!.lines.length ? `${shared!.lines.length} 行` : undefined], ['AR カメラ', d ? (d.ar ? '使った' : '使わなかった') : undefined], ['撮影', item.links?.length ? `${item.links.length} 枚` : undefined], ['終わり方', recovered ? '途中で中断 (最後の保存時刻まで)' : undefined]]} />
      {readSummary(text?.summary) && (
        <div className="tl-optext" data-testid="tl-op-summary">
          <Heading level={4}>要約</Heading>
          <SummaryBody s={readSummary(text?.summary)!} />
        </div>
      )}
      {text === undefined ? null : (
        <>
          {(text?.lines.length || runPhotos.length > 0) ? (
            <div className="tl-optext tl-opcaps">
              {!!text?.lines.length && <Heading level={4}>字幕の本文</Heading>}
              <CaptionsRunView lines={text?.lines ?? []} photos={runPhotos} ids={{ photos: 'tl-op-photos', lines: 'tl-op-text', line: 'tl-op-line' }} />
            </div>
          ) : null}
          {!text?.lines.length && !shared && (
            <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-op-notext">字幕の本文は保存されていません (データ管理で本文の保存を切り替えられます)。</Text>
          )}
        </>
      )}
      {!shared && <RunSessionLink runId={id} start={item.start} end={item.end} onChanged={onChanged} />}
      {item.links?.map((lid) => <Button key={lid} label={`${fmtTime(atOf?.(lid) ?? item.start)} の写真の詳細`} icon={iconEl('camera')} onClick={() => onOpen?.(lid)} data-testid="tl-op-open-photo" />)}
      {!shared && <Button label="字幕を開く" icon={iconEl('captions')} onClick={() => openTab('subs')} data-testid="tl-op-open-subs" />}
      <Text size="sm" color="secondary" textWrap="pretty">{`${fmtTime(item.start)} 開始。音声は保存していません。`}</Text>
    </section>
  );
}

const ANNOUNCE_END: Record<string, string> = { silence: '放送が終わって自動で閉じた', max: '最長の長さで打ち切り', cap: '1 時間の上限に達して閉じた', stop: '待ち受けを止めて閉じた', error: '接続エラー' };

function AnnounceBody({ item, d, id, recovered }: { item: TimelineItem; d: AnnounceData; id: string; recovered: boolean }) {
  const [text, setText] = useState<CaptionText | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void getCaptionText(id).then((t) => alive && setText(t ?? null), () => alive && setText(null));
    return () => { alive = false; };
  }, [id]);
  return (
    <section className="tl-section" data-testid="tl-op-announce">
      <Facts rows={[['長さ', `${Math.max(1, Math.round(d.durationSec))} 秒`], ['聞き取った行数', `${d.lines} 行`], ['文字起こしした音声', `${Math.round(d.audioSec)} 秒`], ['日本語の読み上げ', d.spoken ? 'した' : 'しなかった'], ['感度', ({ low: '低', medium: '中', high: '高' } as Record<string, string>)[d.sensitivity]], ['終わり方', recovered ? '途中で中断 (最後の保存時刻まで)' : ANNOUNCE_END[d.reason]]]} />
      {text === undefined ? null : text && text.lines.length > 0 ? (
        <div className="tl-optext" data-testid="tl-op-text">
          <Heading level={4}>放送の本文</Heading>
          {text.lines.map((l) => (
            <div key={`${l.at}-${l.en}`} className="tl-opcmd">
              <Text size="sm" textWrap="pretty">{l.ja || '…'}</Text>
              <Text size="sm" color="secondary" textWrap="pretty">{l.en}</Text>
            </div>
          ))}
        </div>
      ) : (
        <Text size="sm" color="secondary" textWrap="pretty" data-testid="tl-op-notext">放送の本文は保存されていません (データ管理で本文の保存を切り替えられます)。</Text>
      )}
      <Button label="待ち受けを開く" icon={iconEl('megaphone')} onClick={() => openTab('subs')} data-testid="tl-op-open-standby" />
      <Text size="sm" color="secondary" textWrap="pretty">{`${fmtTime(item.start)} に検出。音声は保存していません。`}</Text>
    </section>
  );
}
