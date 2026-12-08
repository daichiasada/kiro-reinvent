export const PROMPTS = [
  {
    name: 'write_trip_report',
    description: 're:Invent 出張の記録から報告書を書く手順。',
    arguments: [
      { name: 'from', description: '開始日 YYYY-MM-DD', required: false },
      { name: 'to', description: '終了日 YYYY-MM-DD', required: false },
      { name: 'audience', description: '読み手 (例: 上司、チーム)', required: false },
    ],
  },
];

const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').slice(0, n) : '');

export function getPrompt(name: string, args: Record<string, unknown> | undefined) {
  if (name !== 'write_trip_report') return undefined;
  const from = clean(args?.from, 10) || '2026-11-29';
  const to = clean(args?.to, 10) || '2026-12-04';
  const who = clean(args?.audience, 60) || 'チーム';
  const text = [
    `re:Invent 出張の報告書を、${who}向けに ${from} から ${to} の範囲で日本語で書いてください。`,
    '1. get_backup_status で最終バックアップ時刻を確認し、報告書の末尾に「記録は <時刻> のバックアップ時点」と書く。',
    '2. list_days で記録のある日を確認し、範囲内の日ごとに get_day を呼ぶ (nextCursor があれば続ける)。hidden:true の項目は本人が非表示にしたものなので、書かない。',
    '3. 参加したセッション (status: attended) を中心に、メモ (get_memo_report)、字幕 (get_caption_run)、会話 (get_conversation) で中身を補う。',
    '4. 事実はツールの結果だけから書く。出典として項目の id と時刻 (ラスベガス時間) を括弧で付ける。記録に無いことは推測しない。',
    '5. 構成: 概要、日ごとのハイライト、学び、次のアクション。',
  ].join('\n');
  return { description: '出張報告書の手順', messages: [{ role: 'user', content: { type: 'text', text } }] };
}
