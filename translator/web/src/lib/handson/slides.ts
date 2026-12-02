/**
 * Pure text builders for the ハンズオン tab (no IndexedDB, no DOM): Marp slide Markdown, plain Markdown,
 * and the one-entry summary written into the memo report. Checked by scripts/handson-check.mjs.
 * See HANDSON_DESIGN.md.
 */

export interface LabLike {
  title: string;
  startedAt: number;
  endedAt?: number;
}

export interface ShotLike {
  id: string;
  at: number;
  ocrText: string;
  note?: string;
  stepNo?: number;
}

/** Longest memo summary written to the report (an Entry is one text block; keep the report prompt small). */
export const MEMO_MAX_CHARS = 3000;
const KEY_LINES = 6;
const MIN_LINE = 3;

/** Las Vegas clock, like the timeline: labels do not depend on the device zone. */
export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('ja-JP', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function dateLabel(ms: number): string {
  return new Date(ms).toLocaleDateString('ja-JP', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' });
}

/** Shots oldest first (ties by id), numbered from 1 in that order. A stored `stepNo` is kept as the label when present. */
export function orderShots<T extends ShotLike>(shots: T[]): Array<T & { step: number }> {
  return [...shots]
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((s, i) => ({ ...s, step: s.stepNo ?? i + 1 }));
}

/** The first few meaningful OCR lines: trimmed, 3+ characters, duplicates dropped, original order. */
export function keyLines(ocrText: string, max = KEY_LINES): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ocrText.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length < MIN_LINE || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Makes one line safe inside a Marp slide: a line of only dashes would split the slide, HTML would be
 * interpreted, and a leading marker would turn the line into a heading, quote or list.
 */
export function escapeLine(line: string): string {
  const s = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (/^[-=*_]{3,}$/.test(s.trim())) return `\\${s.trim()}`;
  return s.replace(/^(\s*)([#>+\-*]|\d+[.)])(?=\s|$)/, '$1\\$2');
}

const escapeBlock = (text: string) => text.split(/\r?\n/).map(escapeLine).join('\n');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Title for a file name: no path or reserved characters, never empty. */
export function safeFileName(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${base || 'ハンズオン'}.${ext}`;
}

function labHeading(lab: LabLike): string {
  const end = lab.endedAt ? ` - ${clock(lab.endedAt)}` : '';
  return `${dateLabel(lab.startedAt)} ${clock(lab.startedAt)}${end} (ラスベガス時間)`;
}

/**
 * Marp-compatible Markdown: a title slide, then one slide per capture (title, key OCR lines, note, image).
 * `images` maps shot id to a data URI; a shot without one gets no image line.
 */
export function slidesMarkdown(lab: LabLike, shots: ShotLike[], images: Record<string, string> = {}): string {
  const ordered = orderShots(shots);
  const parts: string[] = [
    ['---', 'marp: true', 'theme: default', 'paginate: true', '---'].join('\n'),
    [`# ${escapeLine(oneLine(lab.title) || 'ハンズオン')}`, '', escapeLine(labHeading(lab)), '', `キャプチャ ${ordered.length} 枚`].join('\n'),
  ];
  for (const s of ordered) {
    const lines = keyLines(s.ocrText);
    const slide: string[] = [`## 手順 ${s.step} (${clock(s.at)})`];
    if (lines.length) slide.push('', ...lines.map((l) => `- ${escapeLine(l).replace(/^\\?([-*+])\s/, '$1 ')}`));
    if (s.note?.trim()) slide.push('', `> ${escapeBlock(s.note.trim()).replace(/\n/g, '\n> ')}`);
    if (images[s.id]) slide.push('', `![w:800](${images[s.id]})`);
    parts.push(slide.join('\n'));
  }
  return parts.join('\n\n---\n\n') + '\n';
}

/** Plain Markdown (no images, no Marp header) to paste into any slide tool later. */
export function plainMarkdown(lab: LabLike, shots: ShotLike[]): string {
  const ordered = orderShots(shots);
  const out: string[] = [`# ${escapeLine(oneLine(lab.title) || 'ハンズオン')}`, '', escapeLine(labHeading(lab))];
  if (ordered.length === 0) out.push('', '(キャプチャはまだありません)');
  for (const s of ordered) {
    out.push('', `## 手順 ${s.step} (${clock(s.at)})`);
    const lines = keyLines(s.ocrText, 20);
    if (lines.length) out.push('', ...lines.map((l) => `- ${escapeLine(l).replace(/^\\?([-*+])\s/, '$1 ')}`));
    if (s.note?.trim()) out.push('', `メモ: ${escapeBlock(s.note.trim())}`);
  }
  return out.join('\n') + '\n';
}

/** The single text entry added to the current memo report (報告書用). Capped at MEMO_MAX_CHARS. */
export function memoSummary(lab: LabLike, shots: ShotLike[]): string {
  const ordered = orderShots(shots);
  const lines: string[] = [`ハンズオン「${oneLine(lab.title) || '無題'}」(${labHeading(lab)}) の記録。画面のキャプチャ ${ordered.length} 枚。`];
  for (const s of ordered) {
    const key = keyLines(s.ocrText, 3).join(' / ');
    const note = s.note?.trim() ? ` メモ: ${oneLine(s.note)}` : '';
    lines.push(`手順 ${s.step} (${clock(s.at)}): ${key || '(文字なし)'}${note}`);
  }
  const text = lines.join('\n');
  return text.length <= MEMO_MAX_CHARS ? text : `${text.slice(0, MEMO_MAX_CHARS - 1)}…`;
}
