import { DAYS, LEVEL_LABEL, sourceLink, STATE_SCHEMA, type PickerState, type RebuiltDay, type RebuiltItem } from './core';
import { dayLabel, hm, placeText } from './labels';

/**
 * Self-contained HTML export: readable and printable, with the picker state embedded as JSON so that the file can be
 * imported again. No external resources and no executable script. Format: docs/HTML_EXPORT_SPEC.md.
 */
export const STATE_ELEMENT_ID = 'picker-state';

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** JSON for a script element of type application/json: "<" can never open "</script>" or "<!--". */
export const safeJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const CSS = `
:root { color-scheme: light; }
body { margin: 0; background: #fff; color: #1a1a1a; font: 16px/1.6 system-ui, "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif; }
main { max-width: 56rem; margin: 0 auto; padding: 1.5rem; }
h1 { font-size: 1.5rem; margin: 0 0 .25rem; }
h2 { font-size: 1.25rem; margin: 2rem 0 .75rem; padding-bottom: .25rem; border-bottom: 1px solid #999; }
h3 { font-size: 1.05rem; margin: 0 0 .25rem; overflow-wrap: anywhere; }
.note, .meta { color: #444; font-size: .875rem; overflow-wrap: anywhere; }
.slot { display: grid; grid-template-columns: 4rem minmax(0, 1fr); gap: .75rem; margin-bottom: 1rem; break-inside: avoid; }
.time { font-variant-numeric: tabular-nums; color: #444; }
.cand { border: 1px solid #999; border-radius: .5rem; padding: .75rem; margin-bottom: .5rem; }
.cand.first { border-color: #0b6b6b; border-width: 2px; }
.rank { font-size: .75rem; font-weight: 600; }
.en { color: #444; font-size: .875rem; }
.src a { color: #0b4f9c; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .25rem 1rem; font-size: .875rem; }
dt { color: #444; } dd { margin: 0; overflow-wrap: anywhere; }
footer { margin-top: 2rem; border-top: 1px solid #999; padding-top: .75rem; }
@media (max-width: 36rem) { .slot { grid-template-columns: minmax(0, 1fr); gap: 0; } }
@media print { main { max-width: none; padding: 0; } a { color: #000; } }
`;

function cand(it: Omit<RebuiltItem, 'alt'>, rank: 1 | 2): string {
  const link = sourceLink(it);
  const level = LEVEL_LABEL[it.level];
  const bits = [rank === 1 ? '第 1 候補' : '第 2 候補', level, it.format, it.code].filter(Boolean).map((x) => esc(String(x)));
  return `<article class="cand${rank === 1 ? ' first' : ''}">
<p class="rank">${bits.join(' / ')}</p>
<h3>${esc(it.titleJa)}</h3>
${it.titleJa !== it.title ? `<p class="en" lang="en">${esc(it.title)}</p>\n` : ''}${it.reason ? `<p>${esc(it.reason)}</p>\n` : ''}<p class="meta">${esc(hm(it.start))} - ${esc(hm(it.end))} / ${esc(placeText(it))}${it.track ? ` / ${esc(it.track)}` : ''}</p>
${link ? `<p class="src meta">元リンク (公式カタログ): <a href="${esc(link)}" rel="noopener noreferrer" target="_blank">${esc(link)}</a></p>\n` : ''}</article>`;
}

const row = (k: string, v: string) => (v ? `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>` : '');

export function toHtml(state: PickerState, days: RebuiltDay[]): string {
  const i = state.input;
  const none = '指定なし';
  const exp = { saa: 'SAA 取得レベル', pro: '実務経験が豊富', expert: 'エキスパート' } as const;
  const goal = { basics: '基礎', handson: '手を動かす', latest: '最新情報', deep: '深く学ぶ' } as const;
  const conds = [
    row('レベル', i.experience.map((x) => exp[x]).join(', ') || none),
    row('目的', i.goal.map((x) => goal[x]).join(', ') || none),
    row('参加する日', i.days.length >= DAYS.length ? '全日程' : i.days.map(dayLabel).join(', ')),
    row('時間帯', i.timeFrom === '00:00' && i.timeTo === '23:59' ? none : `${i.timeFrom} - ${i.timeTo}`),
    row('分野', i.tracks.join(', ') || none),
    row('知りたいこと', state.form.keywords),
    row('避けたいもの', i.avoid),
    row('1 日あたり', `${i.perDay} 件`),
  ].join('\n');
  const body = days
    .filter((d) => d.items.length)
    .map(
      (d) => `<section>
<h2>${esc(dayLabel(d.date))}</h2>
${d.items.map((it) => `<div class="slot"><div class="time">${esc(hm(it.start))}<br>${esc(hm(it.end))}</div><div>${cand(it, 1)}${it.alt ? cand(it.alt, 2) : ''}</div></div>`).join('\n')}
</section>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${STATE_SCHEMA} v${state.version}">
<title>re:Invent 2026 おすすめセッション</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>re:Invent 2026 おすすめセッション</h1>
<p class="note">作成: ${esc(state.createdAt)}。時刻はラスベガス現地時間 (PST) です。このファイルは「re:Invent 2026 セッションピッカー」に取り込むと、条件と結果を復元して続きから使えます。</p>
${state.result?.model === 'ergo' ? '<p class="note">この結果は ERGO モード (Amazon Ergo) で作成しました。</p>' : ''}
${state.result?.summary ? `<p>${esc(state.result.summary)}</p>` : ''}
${chatBlock(state)}
<dl>
${conds}
</dl>
${body || '<p>結果はまだありません。</p>'}
<footer class="note">
<p>セッション情報は AWS re:Invent 2026 の公式カタログ (2026-11-22 取得) です。日本語の題名は機械翻訳で、英語の原題を併記しています。おすすめは目安です。本サイトは非公式で、AWS とは関係ありません。</p>
</footer>
</main>
<script type="application/json" id="${STATE_ELEMENT_ID}">${safeJson(state)}</script>
</body>
</html>
`;
}

/** Conversation as plain text (no script): the summary of older talk and the recent turns. Empty when there was no chat. */
function chatBlock(state: PickerState): string {
  const c = state.chat;
  if (!c.turns.length && !c.summary) return '';
  return `<section class="chat">
<h2>相談の内容</h2>
${c.summary ? `<p class="note">これまでの要約: ${esc(c.summary)}</p>` : ''}
<ul>
${c.turns.map((t) => `<li>${t.role === 'user' ? 'あなた' : 'アシスタント'}: ${esc(t.text)}</li>`).join('\n')}
</ul>
</section>`;
}
