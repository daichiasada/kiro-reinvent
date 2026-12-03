import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Fragment, useMemo, useState } from 'react';
import type { ApiDay, ApiItem, RecommendResult } from './api';
import { LEVEL_LABEL, MIN_GAP_MIN, TIGHT_MIN, sourceLink } from './core';
import { dayLabel, hm, placeText } from './labels';
import { AppIcon, iconEl } from './ui/icons';
import { Choice, usePhone } from './ui/Choice';

const REASON_TEXT: Record<string, string> = {
  daily_cap: 'ただいま混雑しているため、AI を使わない簡易おすすめを表示しています。時間をおいてもう一度お試しください。',
  embed_error: 'AI による絞り込みに失敗したため、条件に合うものをルールだけで選んだ簡易おすすめを表示しています。',
  llm_error: 'AI による選定に失敗したため、条件に合うものをルールだけで選んだ簡易おすすめを表示しています。',
  llm_invalid: 'AI の選定結果が条件に合わなかったため、ルールだけで選んだ簡易おすすめを表示しています。',
  llm_disabled: 'AI を使わない簡易おすすめを表示しています。',
};

type Cand = Omit<ApiItem, 'alt'>;

function Candidate({ it, rank, testid }: { it: Cand; rank: 1 | 2; testid: string }) {
  const level = LEVEL_LABEL[it.level];
  const link = sourceLink(it);
  return (
    <article className={`cand rank-${rank}`} data-testid={testid} aria-label={`${rank === 1 ? '第 1 候補' : '第 2 候補'}: ${it.titleJa}`}>
      <Stack gap={1.5}>
        <Stack direction="horizontal" gap={1} wrap="wrap" align="center">
          <Badge label={rank === 1 ? '第 1 候補' : '第 2 候補'} variant={rank === 1 ? 'teal' : 'neutral'} />
          {level ? <Badge label={level} variant="neutral" /> : null}
          {it.format ? <Badge label={it.format} variant="neutral" /> : null}
          <Text type="supporting">{it.code}</Text>
          {link ? (
            <a className="src-link" href={link} target="_blank" rel="noopener noreferrer" data-testid="source-link" aria-label={`${it.code} を公式カタログで開く (新しいタブ)`}>
              <AppIcon name="external" />
              <Text type="supporting">公式カタログで見る</Text>
            </a>
          ) : null}
        </Stack>
        <Heading level={3} className="cand-title">
          {it.titleJa}
        </Heading>
        {it.titleJa !== it.title ? (
          <span lang="en">
            <Text type="supporting">{it.title}</Text>
          </span>
        ) : null}
        {it.reason ? <Text className="reason">{it.reason}</Text> : null}
        <Stack direction="horizontal" gap={3} wrap="wrap">
          <span className="meta">
            <AppIcon name="clock" />
            <Text type="supporting">{hm(it.start)} - {hm(it.end)}</Text>
          </span>
          <span className="meta">
            <AppIcon name="pin" />
            <Text type="supporting">{placeText(it)}</Text>
          </span>
        </Stack>
      </Stack>
    </article>
  );
}

function DayView({ day }: { day: ApiDay }) {
  return (
    <section className="day" aria-labelledby={`day-${day.date}`}>
      <Heading level={2} id={`day-${day.date}`}>
        {dayLabel(day.date)}
      </Heading>
      <ol className="slots">
        {day.items.map((it, i) => (
          <li className="slot" key={it.id} data-testid={`slot-${day.date}-${i}`}>
            <Text type="label" className="slot-time">
              {hm(it.start)}
              <span className="dash" aria-hidden="true"> – </span>
              <br />
              {hm(it.end)}
            </Text>
            <Candidate it={it} rank={1} testid={`cand1-${day.date}-${i}`} />
            {it.alt ? <Candidate it={it.alt} rank={2} testid={`cand2-${day.date}-${i}`} /> : <span className="cand empty" aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </section>
  );
}

const ms = (iso: string) => Date.parse(iso);
const venueChange = (a: ApiItem, b: ApiItem) => a.venueId !== b.venueId;

/** A relaxed day: at most 4 sessions, at least 45 min apart (60 when the venue changes). AI picks come first. */
export function relaxedDay(day: ApiDay): ApiItem[] {
  const chosen: ApiItem[] = [];
  const order = day.items.toSorted((a, b) => (a.source === b.source ? ms(a.start) - ms(b.start) : a.source === 'ai' ? -1 : 1));
  for (const it of order) {
    if (chosen.length >= 4) break;
    const ok = chosen.every((o) => {
      const [x, y] = ms(o.end) <= ms(it.start) ? [o, it] : [it, o];
      if (ms(x.end) > ms(y.start)) return false;
      const gap = (ms(y.start) - ms(x.end)) / 60000;
      return gap >= (venueChange(x, y) ? 60 : TIGHT_MIN);
    });
    if (ok) chosen.push(it);
  }
  return chosen.sort((a, b) => ms(a.start) - ms(b.start));
}

function Between({ a, b }: { a: ApiItem; b: ApiItem }) {
  const gap = Math.round((ms(b.start) - ms(a.end)) / 60000);
  const move = venueChange(a, b);
  const tight = move && gap < TIGHT_MIN + MIN_GAP_MIN;
  const h = Math.floor(gap / 60);
  const span = h ? `${h} 時間 ${gap % 60 ? `${gap % 60} 分` : ''}` : `${gap} 分`;
  return (
    <li className="between" data-testid="between">
      <AppIcon name={move ? 'walk' : 'rest'} />
      <Text type="supporting">{move ? `会場間の移動 (${placeText(a).split(' / ')[0]} から ${placeText(b).split(' / ')[0]})。あいだは ${span}${tight ? '。余裕は少なめです' : ''}` : `同じ会場。休憩や昼食に ${span}`}</Text>
    </li>
  );
}

function Relaxed({ days }: { days: ApiDay[] }) {
  const [date, setDate] = useState(days[0]?.date ?? '');
  const day = days.find((d) => d.date === date) ?? days[0];
  const items = useMemo(() => (day ? relaxedDay(day) : []), [day]);
  if (!day) return null;
  return (
    <section className="day" aria-label="1 日ゆったりプラン" data-testid="relaxed">
      <Stack direction="horizontal" gap={3} align="end" wrap="wrap">
        <Selector label="日にち" value={day.date} onChange={(v) => v && setDate(v)} options={days.map((d) => ({ value: d.date, label: dayLabel(d.date) }))} />
        <Text type="supporting">詰め込まず、移動と休憩に余裕がある順に最大 4 件へ絞っています。</Text>
      </Stack>
      <ol className="slots tight">
        {items.map((it, i) => (
          <Fragment key={it.id}>
            {i > 0 ? <Between a={items[i - 1]} b={it} /> : null}
            <li className="slot single">
              <Text type="label" className="slot-time">
                {hm(it.start)}
                <span className="dash" aria-hidden="true"> – </span>
                <br />
                {hm(it.end)}
              </Text>
              <Candidate it={it} rank={1} testid={`relaxed-${i}`} />
            </li>
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

export interface ResultsProps {
  result: RecommendResult;
  onCsv: () => void;
  onIcs: () => void;
  onHtml: () => void;
  htmlDisabled?: boolean;
  onPrint: () => void;
  onShare: () => void;
  shareState: 'idle' | 'copied' | 'failed';
  shareUrl: string;
  /** Shown under the toolbar, e.g. the notice that the saved HTML contains the chat. */
  htmlNote?: string;
}

export function Results({ result, onCsv, onIcs, onHtml, htmlDisabled, onPrint, onShare, shareState, shareUrl, htmlNote }: ResultsProps) {
  const phone = usePhone();
  const [view, setView] = useState<'all' | 'relaxed'>('all');
  const total = result.days.reduce((n, d) => n + d.items.length, 0);
  const shareable = result.mode === 'ai';
  return (
    <Stack gap={4} data-testid="results">
      {result.mode === 'fallback' ? (
        <Banner
          status="warning"
          collapsible={false}
          title={result.congested ? '混雑中のため簡易おすすめです' : '簡易おすすめを表示しています'}
          description={REASON_TEXT[result.fallbackReason ?? 'llm_error']}
          data-testid="fallback-banner"
        />
      ) : null}

      {result.ergo?.notice ? <Banner status="info" collapsible={false} title={result.ergo.notice} data-testid="ergo-notice" /> : null}

      <Card padding={4}>
        <Stack gap={3}>
          <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
            <Heading level={2}>おすすめセッション</Heading>
            <Badge label={`${total} 件`} variant="teal" />
            {result.mode === 'ai' ? <Badge label="AI が選定" variant="neutral" icon={iconEl('sparkles')} /> : <Badge label="簡易" variant="warning" />}
            {result.mode === 'ai' && result.model === 'ergo' ? <Badge label="ERGO" variant="teal" data-testid="ergo-badge" /> : null}
            {result.cached ? <Badge label="保存済みの結果" variant="neutral" /> : null}
          </Stack>
          {result.summary ? <Text data-testid="summary">{result.summary}</Text> : null}
          {result.ergo?.used && typeof result.ergo.capLeft === 'number' ? <Text type="supporting" data-testid="ergo-left">ERGO の本日の残り枠 (全員共通): {result.ergo.capLeft} 回</Text> : null}
          <Stack direction="horizontal" gap={2} wrap="wrap" className="no-print">
            <Button label="CSV で保存" icon={iconEl('sheet')} onClick={onCsv} data-testid="export-csv" />
            <Button label="カレンダー (ICS) で保存" icon={iconEl('calendar')} onClick={onIcs} data-testid="export-ics" />
            <Button label="HTML で保存" icon={iconEl('download')} onClick={onHtml} isDisabled={htmlDisabled} data-testid="export-html" />
            <Button label="印刷" icon={iconEl('print')} onClick={onPrint} data-testid="print" />
            <Button label={shareState === 'copied' ? 'コピーしました' : '共有リンクをコピー'} icon={iconEl(shareState === 'copied' ? 'check' : 'link')} onClick={onShare} isDisabled={!shareable} data-testid="share" />
          </Stack>
          {htmlNote ? <Text type="supporting" className="no-print" data-testid="html-note">{htmlNote}</Text> : null}
          {!shareable ? <Text type="supporting">簡易おすすめは共有リンクを作れません。</Text> : null}
          {shareState === 'copied' ? <Text type="supporting" data-testid="share-url">{shareUrl}</Text> : null}
          {shareState === 'failed' ? <Text type="supporting" color="accent">コピーできませんでした。リンク: {shareUrl}</Text> : null}
          {phone ? (
            <details className="no-print result-notes">
              <summary>保存と公式カタログについて</summary>
              <Stack gap={2}>
                <Text type="supporting" className="no-print">
            「公式カタログで見る」は、セッションコードで検索した状態の公式カタログ (AWS) を新しいタブで開きます。個別セッションのページは公開されていません。ICS には同じリンクを入れています。
                </Text>
                <Text type="supporting" className="no-print">
            CSV と ICS は re:Translate のイベント画面の「取り込み」でそのまま読み込めます。時刻はラスベガス現地時間 (PST) です。
                </Text>
              </Stack>
            </details>
          ) : (
            <>
          <Text type="supporting" className="no-print">
            「公式カタログで見る」は、セッションコードで検索した状態の公式カタログ (AWS) を新しいタブで開きます。個別セッションのページは公開されていません。ICS には同じリンクを入れています。
          </Text>
          <Text type="supporting" className="no-print">
            CSV と ICS は re:Translate のイベント画面の「取り込み」でそのまま読み込めます。時刻はラスベガス現地時間 (PST) です。
          </Text>
            </>
          )}
        </Stack>
      </Card>

      <nav className="no-print" aria-label="表示の切り替え">
        <Choice
          label="表示"
          hideLabel
          items={[{ id: 'all', ja: '日ごとの候補' }, { id: 'relaxed', ja: '1 日ゆったりプラン' }]}
          value={view}
          onChange={setView}
        />
      </nav>

      {total === 0 ? (
        <Banner status="info" collapsible={false} title="条件に合うセッションが見つかりませんでした" description="日にちや時間帯、避けたいものを減らして、もう一度お試しください。" data-testid="empty" />
      ) : view === 'all' ? (
        <Stack gap={5}>
          {result.days.filter((d) => d.items.length).map((d) => (
            <DayView key={d.date} day={d} />
          ))}
        </Stack>
      ) : (
        <Relaxed days={result.days.filter((d) => d.items.length)} />
      )}
    </Stack>
  );
}
