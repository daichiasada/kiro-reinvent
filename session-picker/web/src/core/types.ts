/** One catalog entry of src/data/events.json (times are Las Vegas local, ISO with offset). */
export interface PickerEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  type: string;
  label?: string;
  room?: string;
  source?: string;
  code?: string;
  venueId?: string;
}

/** Session formats the user can choose. */
export type Format = 'breakout' | 'chalk-talk' | 'workshop' | 'builders' | 'code-talk' | 'lightning';
export const FORMATS: { id: Format; ja: string; hint: string }[] = [
  { id: 'breakout', ja: 'ブレイクアウト', hint: '講演形式。英語を聞く時間が長い' },
  { id: 'chalk-talk', ja: 'チョークトーク', hint: 'ホワイトボードで議論。質問しやすい' },
  { id: 'workshop', ja: 'ワークショップ', hint: '手を動かす。英語は読めば進められる' },
  { id: 'builders', ja: 'ビルダーズセッション', hint: '少人数で手を動かす' },
  { id: 'code-talk', ja: 'コードトーク', hint: 'コードを見ながら解説' },
  { id: 'lightning', ja: 'ライトニングトーク', hint: '20分前後の短い講演' },
];

export type Experience = 'saa' | 'pro' | 'expert';
export type Goal = 'basics' | 'handson' | 'latest' | 'deep';

/** Validated, sanitized user input (the only shape that reaches the model). */
export interface PickerInput {
  /** Empty means no level preference. Legacy payloads carry a single string (read by validateInput). */
  experience: Experience[];
  /** Empty means no goal preference. */
  goal: Goal[];
  tracks: string[];
  keywords: string;
  formats: Format[];
  days: string[];
  timeFrom: string;
  timeTo: string;
  venues: string[];
  avoid: string;
  englishAnxiety: boolean;
  perDay: number;
}

export interface Scored {
  event: PickerEvent;
  score: number;
  /** Short reason codes for rule-based explanations. */
  reasons: string[];
}

export interface PlanItem {
  event: PickerEvent;
  reason: string;
  source: 'ai' | 'rule';
}
export interface DayPlan {
  date: string;
  items: PlanItem[];
}
export type DropWhy = 'unknown' | 'duplicate' | 'overlap' | 'hop' | 'day-full' | 'not-selected-day';
export interface ValidPlan {
  summary: string;
  days: DayPlan[];
  dropped: { id: string; why: DropWhy }[];
}
