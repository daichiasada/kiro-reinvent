import { emptyMemory, labelList, parseMemory, validateInput, sanitizeText, type Memory, type PickerInput } from './core';

/**
 * Session memory of the chat, kept only in this tab's sessionStorage.
 * Why sessionStorage and not localStorage: the memory holds what the user typed (interests, free text). On a shared PC
 * localStorage would leave that behind for the next person. sessionStorage survives a reload of the tab and is gone
 * when the tab is closed. Nothing is stored on the server.
 */
export const SESSION_KEY = 'reinvent-picker:session:v1';

export interface Extras {
  keywords: string;
  role: string[];
  years: string[];
  certs: string[];
  services: string[];
}
export interface SessionData {
  memory: Memory;
  input: PickerInput;
  extras: Extras;
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8).map((x) => sanitizeText(x, 60)) : []);

/** Read the saved session. Corrupt or foreign data gives null (a fresh start). Never throws. */
export function loadSession(): SessionData | null {
  try {
    const text = window.sessionStorage.getItem(SESSION_KEY);
    if (!text) return null;
    const o = JSON.parse(text) as Record<string, unknown>;
    const v = validateInput(o.input);
    if (!v.ok || !v.value) return null;
    const x = (o.extras && typeof o.extras === 'object' ? o.extras : {}) as Record<string, unknown>;
    const extras: Extras = {
      keywords: sanitizeText(x.keywords, 200),
      role: labelList(x.role),
      years: labelList(x.years),
      certs: strs(x.certs),
      services: strs(x.services),
    };
    return { memory: parseMemory(JSON.stringify(o.memory ?? null)), input: v.value, extras };
  } catch {
    return null;
  }
}

export function saveSession(d: SessionData): void {
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(d));
  } catch {
    /* storage full or blocked: the chat still works for this page view */
  }
}

export function clearSession(): void {
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export { emptyMemory };
