/**
 * 会話タブの設定 (this device only, localStorage). Pure helpers so scripts/conv-check.mjs can assert them.
 *
 * Defaults and why:
 * - layout 'solo': 浅田 holds the phone and presses both buttons. 'facing' (top half upside down for the
 *   partner) stays available.
 * - replyStyle 'speak': Polly reads 浅田's English out loud through the speaker. 'self' shows the English with
 *   a katakana reading so he can say it himself.
 * - readPartnerJa false: the mic is muted while TTS plays (echo guard), so reading the partner's Japanese into
 *   the earphones would drop the partner's next words.
 * - alwaysListen false: the microphone is never opened by itself the first time (browser permission and privacy);
 *   the user turns it on once, after that it starts by itself only while the browser already allows the mic.
 */
import type { Lang } from './transcribe';

export type ConvLayout = 'solo' | 'facing';
export type ReplyStyle = 'speak' | 'self';
export interface ConvSettings {
  layout: ConvLayout;
  replyStyle: ReplyStyle;
  readPartnerJa: boolean;
  /** Issue #34: English is listened to all the time (solo layout). Off until the user turns it on once on this device. */
  alwaysListen: boolean;
}

export const CONV_SETTINGS_KEY = 'convSettings';
export const CONV_DEFAULTS: ConvSettings = { layout: 'solo', replyStyle: 'speak', readPartnerJa: false, alwaysListen: false };

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const local = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

/** Reads the settings; unknown or broken values fall back to the defaults one field at a time. */
export function loadConvSettings(store: Store | null = local()): ConvSettings {
  let raw: Partial<Record<keyof ConvSettings, unknown>> = {};
  try {
    const v = JSON.parse(store?.getItem(CONV_SETTINGS_KEY) ?? 'null');
    if (v && typeof v === 'object') raw = v;
  } catch { /* broken JSON: defaults */ }
  return {
    layout: raw.layout === 'facing' || raw.layout === 'solo' ? raw.layout : CONV_DEFAULTS.layout,
    replyStyle: raw.replyStyle === 'self' || raw.replyStyle === 'speak' ? raw.replyStyle : CONV_DEFAULTS.replyStyle,
    readPartnerJa: typeof raw.readPartnerJa === 'boolean' ? raw.readPartnerJa : CONV_DEFAULTS.readPartnerJa,
    alwaysListen: typeof raw.alwaysListen === 'boolean' ? raw.alwaysListen : CONV_DEFAULTS.alwaysListen,
  };
}

/** Merges a change into the stored settings and returns the result. */
export function saveConvSettings(change: Partial<ConvSettings>, store: Store | null = local()): ConvSettings {
  const next = { ...loadConvSettings(store), ...change };
  try {
    store?.setItem(CONV_SETTINGS_KEY, JSON.stringify(next));
  } catch { /* storage unavailable: the setting lasts until reload */ }
  return next;
}

/** The two big buttons of the solo layout: 相手が話す listens for English, 自分が話す for Japanese. */
export const buttonLang = (who: 'partner' | 'me'): Lang => (who === 'partner' ? 'en-US' : 'ja-JP');

/**
 * What is read aloud automatically when an utterance is final (null = nothing).
 * 浅田's Japanese -> English via Polly when the 英語を読み上げ toggle is on and replyStyle is 'speak'.
 * The partner's English -> Japanese only when readPartnerJa is on.
 */
export function autoSpeech(
  u: { lang: Lang; translated: string; failed?: boolean },
  s: Pick<ConvSettings, 'replyStyle' | 'readPartnerJa'>,
  tts: boolean,
): { text: string; lang: Lang } | null {
  if (u.failed || !u.translated.trim()) return null;
  if (u.lang === 'ja-JP') return tts && s.replyStyle === 'speak' ? { text: u.translated, lang: 'en-US' } : null;
  return s.readPartnerJa ? { text: u.translated, lang: 'ja-JP' } : null;
}

/** Whether a katakana reading is fetched for this final utterance (solo layout, replyStyle 'self', own words). */
export const wantsKatakana = (u: { lang: Lang; translated: string; failed?: boolean }, s: ConvSettings) =>
  s.layout === 'solo' && s.replyStyle === 'self' && u.lang === 'ja-JP' && !u.failed && !!u.translated.trim();
