import { ConverseStreamCommand, type ContentBlock } from '@aws-sdk/client-bedrock-runtime';
import { getConfig } from '../config';
import { bedrock } from './aws';
import type { Entry, Report } from './db';
import { blobToDataUrl, toJpeg } from './image';

const MAX_IMAGES = 10;

const SYSTEM_PROMPT = `あなたは、AWS re:Invent に参加した日本人エンジニアの出張報告書を作成するアシスタントです。
入力は、参加者が現地で話して記録したメモ (音声認識のため誤字や言い間違いを含む) と写真です。
社内の同僚や上司が読む日本語の報告書を Markdown で作成してください。

構成:
# (内容を表す具体的なタイトル)
## 概要 (3行以内)
## 要点 (箇条書き)
## 詳細 (セッションやトピックごとに ### の見出し)
## 所感・自社への示唆
## 次のアクション (箇条書き)

ルール:
- メモと写真にない事実を作らない。写真から直接読み取れる以上の推測 (周辺環境や評価など) はしない。不明な点は「(要確認)」と書く。
- 概要を含め、すべての文を「である調」で統一する (です・ます調は使わない)。
- 音声認識の誤りと思われる語は、文脈から正しい語に直す (例: リインベント→re:Invent、ラムダ→Lambda)。
- 写真を根拠にした内容には [写真N] と番号を添える。
- 年や日付は入力の「記録日」に従い、それ以外の年を書かない。
- 敬体ではなく、である調の簡潔な文体にする。`;

const time = (t: number) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Photo entries in report order, numbered from 1 (shared by prompt and export). */
export const photosOf = (entries: Entry[]) => entries.filter((e) => e.kind === 'photo' && e.photo);

/** Streams a Markdown report built from the memo entries and photos. */
export async function generateReport(report: Report, entries: Entry[], onText: (delta: string) => void, signal?: AbortSignal) {
  const photos = photosOf(entries);
  const d = new Date(entries[0]?.at ?? report.createdAt);
  const content: ContentBlock[] = [
    { text: `レポート名: ${report.title}\n記録日: ${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 (年はこの日付を使う)\n以下が時系列のメモです。` },
  ];
  for (const e of entries) {
    if (e.kind === 'text' && e.text?.trim()) {
      content.push({ text: `[${time(e.at)}] ${e.text.trim()}` });
    } else if (e.kind === 'photo' && e.photo) {
      const n = photos.indexOf(e) + 1;
      content.push({ text: `[${time(e.at)}] [写真${n}]${e.caption ? ` ${e.caption}` : ''}` });
      if (n <= MAX_IMAGES) {
        const jpeg = await toJpeg(e.photo, 1024, 0.8);
        content.push({ image: { format: 'jpeg', source: { bytes: new Uint8Array(await jpeg.arrayBuffer()) } } });
      }
    }
  }
  if (content.length === 1) throw new Error('メモがまだありません');
  content.push({ text: '上記から報告書を作成してください。' });

  const res = await bedrock().send(
    new ConverseStreamCommand({
      modelId: getConfig().modelId,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [{ role: 'user', content }],
      inferenceConfig: { maxTokens: 3000 },
    }),
    { abortSignal: signal },
  );
  for await (const ev of res.stream ?? []) {
    const t = ev.contentBlockDelta?.delta?.text;
    if (t) onText(t);
  }
}

// ---------- Minimal, escape-first Markdown → HTML (headings, lists, bold) ----------
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`);
const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[写真(\d+)\]/g, '<a href="#photo-$1">[写真$1]</a>');

export function markdownToHtml(md: string): string {
  // Models sometimes start with "##"; always render the first heading as the title.
  if (!/^#\s/m.test(md)) md = md.replace(/^#{2,4}\s/m, '# ');
  const out: string[] = [];
  let list = false;
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    const li = /^\s*[-*・]\s+(.*)$/.exec(line);
    if (li) {
      if (!list) out.push('<ul>');
      list = true;
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (list) {
      out.push('</ul>');
      list = false;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

/** Self-contained HTML (photos embedded) that opens anywhere and prints to PDF. */
export async function exportHtml(report: Report, entries: Entry[], markdown: string): Promise<Blob> {
  const photos = await Promise.all(
    photosOf(entries).map(async (e, i) => {
      const src = await blobToDataUrl(await toJpeg(e.photo!, 1600));
      return `<figure id="photo-${i + 1}"><img src="${src}" alt="写真${i + 1}"><figcaption>[写真${i + 1}] ${esc(time(e.at))} ${esc(e.caption ?? '')}</figcaption></figure>`;
    }),
  );
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(report.title)}</title>
<style>body{font-family:system-ui,'Noto Sans JP',sans-serif;max-width:820px;margin:24px auto;padding:0 16px;line-height:1.7;color:#111}
h1{border-bottom:2px solid #7c3aed;padding-bottom:6px}h2{margin-top:28px;border-left:4px solid #06b6d4;padding-left:8px}
figure{margin:16px 0;page-break-inside:avoid}img{max-width:100%;border-radius:8px}figcaption{color:#555;font-size:14px}
a{color:#6d28d9}.meta{color:#666;font-size:13px}</style></head><body>
${markdownToHtml(markdown)}
${photos.length ? `<h2>写真</h2>${photos.join('\n')}` : ''}
<p class="meta">作成: re:Translate / ${esc(new Date().toLocaleString('ja-JP'))}</p>
</body></html>`;
  return new Blob([html], { type: 'text/html' });
}

export const fileName = (report: Report, ext: string) => `${report.title.replace(/[\\/:*?"<>|\s]+/g, '_')}.${ext}`;

/** Android share sheet (Slack, Gmail, Drive…) with the report text and photos. */
export async function shareReport(report: Report, entries: Entry[], markdown: string): Promise<'shared' | 'copied'> {
  const files = await Promise.all(
    photosOf(entries).map(async (e, i) => new File([await toJpeg(e.photo!, 1600)], `photo-${i + 1}.jpg`, { type: 'image/jpeg' })),
  );
  const data: ShareData = { title: report.title, text: markdown };
  if (files.length && navigator.canShare?.({ files })) data.files = files;
  if (navigator.share) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'shared'; // user closed the sheet
    }
  }
  await navigator.clipboard.writeText(markdown);
  return 'copied';
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
