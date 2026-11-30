import type { SensitivityId } from './vad';

/** 待ち受けの設定 (この端末の localStorage)。 */
export interface StandbySettings {
  sensitivity: SensitivityId;
  /** Transcribe seconds allowed per rolling hour. */
  capMin: number;
  speakJa: boolean;
  earphone: boolean;
}
export const CAP_CHOICES = [5, 10, 20] as const;
export const DEFAULT_SETTINGS: StandbySettings = { sensitivity: 'medium', capMin: 10, speakJa: true, earphone: false };
const KEY = 'announceStandby';

export function loadSettings(): StandbySettings {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<StandbySettings>;
    return {
      sensitivity: o.sensitivity === 'low' || o.sensitivity === 'high' ? o.sensitivity : 'medium',
      capMin: (CAP_CHOICES as readonly number[]).includes(o.capMin as number) ? (o.capMin as number) : DEFAULT_SETTINGS.capMin,
      speakJa: typeof o.speakJa === 'boolean' ? o.speakJa : DEFAULT_SETTINGS.speakJa,
      earphone: o.earphone === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
export function saveSettings(s: StandbySettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not kept */ }
}

const USAGE = 'announceUsage';
export function loadUsage(): unknown {
  try { return JSON.parse(localStorage.getItem(USAGE) ?? '[]'); } catch { return []; }
}
export function saveUsage(rows: { at: number; sec: number }[]) {
  try { localStorage.setItem(USAGE, JSON.stringify(rows)); } catch { /* not kept */ }
}
