import { DAYS, DEFAULT_INPUT, sanitizeText, validateInput } from './schema';
import { TRACKS } from './meta';
import { FORMATS } from './types';
import type { PickerInput } from './types';

/**
 * Chat contract shared by the web app (session memory) and the Lambda (request and reply validation).
 * Pure TypeScript, no DOM or Node APIs. The server is stateless: every request carries the memory.
 */
export const CHAT_LIMITS = {
  message: 500,
  turnText: 500,
  /** Recent turns (messages, user and assistant each count one) sent with a request and kept in memory. */
  recentTurns: 6,
  summary: 800,
  reply: 400,
  quickReplies: 4,
  quickReplyLen: 30,
  /** User messages per session. Beyond this the server answers without calling the model. */
  maxTurnCount: 20,
  maxBody: 16000,
} as const;

export interface MemoryTurn {
  role: 'user' | 'assistant';
  text: string;
}
export interface ChatSessionState {
  /** Current conditions (same shape as the form). */
  input: PickerInput;
  /** Compressed older conversation, at most 800 characters. */
  summary: string;
  turns: MemoryTurn[];
  /** User messages sent so far in this session. */
  turnCount: number;
}
export interface ChatRequest {
  state: ChatSessionState;
  message: string;
  action?: 'recommend';
}
export interface ChatReply {
  ok: true;
  reply: string;
  input: PickerInput;
  ready: boolean;
  quickReplies: string[];
  summary: string;
  mode: 'ai' | 'fallback';
  /** True when the session turn limit stopped the call. */
  turnLimit?: boolean;
  /** Keys of the input that this reply changed. */
  changed: string[];
  /** Which model answered (set by the server when ERGO was requested). */
  model?: 'default' | 'ergo';
  /** Present when ERGO was requested. notice is set when the server fell back to the default model. */
  ergo?: { requested: boolean; used: boolean; capLeft?: number; notice?: string };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export type ChatRequestResult = { ok: true; value: ChatRequest } | { ok: false; errors: string[] };

/** Allowlist validation of an incoming chat request. Unknown fields are dropped. */
export function validateChatRequest(raw: unknown): ChatRequestResult {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ['リクエストはオブジェクトで指定してください'] };
  const st = raw.state;
  if (!isObj(st)) return { ok: false, errors: ['state: オブジェクトで指定してください'] };
  const v = validateInput(st.input);
  if (!v.ok || !v.value) errors.push(...v.errors.map((e) => `state.input.${e}`));
  const summary = st.summary === undefined ? '' : typeof st.summary === 'string' ? sanitizeText(st.summary, CHAT_LIMITS.summary) : (errors.push('state.summary: 文字列で指定してください'), '');
  const turns: MemoryTurn[] = [];
  if (st.turns !== undefined) {
    if (!Array.isArray(st.turns) || st.turns.length > CHAT_LIMITS.recentTurns) errors.push(`state.turns: 配列 (最大 ${CHAT_LIMITS.recentTurns} 件) で指定してください`);
    else
      for (const t of st.turns) {
        if (!isObj(t) || (t.role !== 'user' && t.role !== 'assistant') || typeof t.text !== 'string') {
          errors.push('state.turns: 形式が正しくありません');
          break;
        }
        const text = sanitizeText(t.text, CHAT_LIMITS.turnText);
        if (text) turns.push({ role: t.role, text });
      }
  }
  let turnCount = 0;
  if (st.turnCount !== undefined) {
    if (typeof st.turnCount === 'number' && Number.isInteger(st.turnCount) && st.turnCount >= 0 && st.turnCount <= 1000) turnCount = st.turnCount;
    else errors.push('state.turnCount: 0 以上の整数で指定してください');
  }
  const action = raw.action;
  if (action !== undefined && action !== 'recommend') errors.push('action: 許可されていない値です');
  let message = '';
  if (raw.message !== undefined) {
    if (typeof raw.message !== 'string') errors.push('message: 文字列で指定してください');
    else {
      if (raw.message.length > CHAT_LIMITS.message * 4) errors.push(`message: 長すぎます (最大 ${CHAT_LIMITS.message} 文字)`);
      message = sanitizeText(raw.message, CHAT_LIMITS.message);
    }
  }
  if (!message && action !== 'recommend') errors.push('message: 入力してください');
  if (errors.length || !v.value) return { ok: false, errors: errors.slice(0, 10) };
  return { ok: true, value: { state: { input: v.value, summary, turns, turnCount }, message, ...(action === 'recommend' ? { action: 'recommend' as const } : {}) } };
}

export const PATCH_KEYS = ['experience', 'goal', 'tracks', 'keywords', 'formats', 'days', 'timeFrom', 'timeTo', 'venues', 'avoid', 'englishAnxiety', 'perDay'] as const;

/**
 * Apply a patch key by key: a key is kept only when the whole input stays valid with it (allowlist of validateInput).
 * Keys outside PATCH_KEYS and keys with bad values are ignored. Returns the new input and the keys that changed.
 */
export function applyPatch(current: PickerInput, patch: unknown): { input: PickerInput; changed: string[] } {
  if (!isObj(patch)) return { input: current, changed: [] };
  let input = current;
  const changed: string[] = [];
  for (const k of PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, k) || patch[k] === undefined || patch[k] === null) continue;
    const v = validateInput({ ...input, [k]: patch[k] });
    if (!v.ok || !v.value) continue;
    if (JSON.stringify(v.value[k]) === JSON.stringify(input[k])) continue;
    input = v.value;
    changed.push(k);
  }
  return { input, changed };
}

/** Internal field names and enum values. The user must never see them in a reply or a quick reply. */
export const IDENT_LEAK = /englishAnxiety|perDay|timeFrom|timeTo|inputPatch|quickReplies|\b(?:handson|chalk-talk|code-talk|caesars-forum|caesars-palace)\b|\b(?:experience|goal|tracks|formats|days|venues|avoid|keywords)\s*[:=]|\b2026-\d\d-\d\d\b/;

/** Chalk Talk is written チョークトーク. Known misspellings the model produces are corrected deterministically. */
export const CHALK_TALK_JA = 'チョークトーク';
export function fixGlossary(t: string): string {
  return t.replace(/チャル[トク]トーク|チョルクトーク|チャークトーク|チョークトク/g, CHALK_TALK_JA);
}

const LEAK = /submit_chat|<\/?(data|profile|state)>|You are the chat assistant|You are a session recommender/i;

export interface ModelReply {
  reply: string;
  input: PickerInput;
  ready: boolean;
  quickReplies: string[];
  summary: string;
  changed: string[];
}
export type ModelReplyResult = { ok: true; value: ModelReply } | { ok: false; reason: string };

/** Validate the (untrusted) tool output of the model. Anything unusable is rejected so the caller can fall back. */
export function validateModelReply(raw: unknown, current: PickerInput, prevSummary = ''): ModelReplyResult {
  if (!isObj(raw)) return { ok: false, reason: 'not_object' };
  if (typeof raw.reply !== 'string') return { ok: false, reason: 'reply_type' };
  const reply = fixGlossary(sanitizeText(raw.reply, CHAT_LIMITS.reply));
  if (!reply) return { ok: false, reason: 'reply_empty' };
  if ([...raw.reply].length > CHAT_LIMITS.reply * 3) return { ok: false, reason: 'reply_huge' };
  if (LEAK.test(reply)) return { ok: false, reason: 'reply_leak' };
  if (IDENT_LEAK.test(reply)) return { ok: false, reason: 'reply_ident' };
  if (raw.ready !== undefined && typeof raw.ready !== 'boolean') return { ok: false, reason: 'ready_type' };
  const qr: string[] = [];
  if (raw.quickReplies !== undefined) {
    if (!Array.isArray(raw.quickReplies) || raw.quickReplies.length > CHAT_LIMITS.quickReplies * 3) return { ok: false, reason: 'quick_type' };
    for (const q of raw.quickReplies) {
      if (typeof q !== 'string') return { ok: false, reason: 'quick_type' };
      const t = fixGlossary(sanitizeText(q, CHAT_LIMITS.quickReplyLen + 1));
      if (t && [...t].length <= CHAT_LIMITS.quickReplyLen && !qr.includes(t) && !LEAK.test(t) && !IDENT_LEAK.test(t)) qr.push(t);
    }
  }
  if (raw.summary !== undefined && typeof raw.summary !== 'string') return { ok: false, reason: 'summary_type' };
  const summary = typeof raw.summary === 'string' && raw.summary.trim() && !LEAK.test(raw.summary) ? fixGlossary(sanitizeText(raw.summary, CHAT_LIMITS.summary)) : prevSummary;
  const { input, changed } = applyPatch(current, raw.inputPatch);
  return { ok: true, value: { reply, input, ready: raw.ready === true, quickReplies: qr.slice(0, CHAT_LIMITS.quickReplies), summary, changed } };
}

// ---------- rule based fallback (no model) ----------
export type Topic = 'topic' | 'goal' | 'format' | 'days' | 'avoid';
/** Question order: topic or services, purpose, format, days, things to avoid. */
const QUESTIONS: { topic: Topic; ask: string; chips: string[] }[] = [
  { topic: 'topic', ask: 'まず、知りたい分野やサービスを教えてください。(例: Bedrock、IAM、コスト削減)', chips: ['生成 AI', 'セキュリティ', 'コンテナ', 'データベース'] },
  { topic: 'goal', ask: '今回の目的は何ですか。基礎固め、ハンズオン、最新情報、深掘りのどれに近いですか。', chips: ['基礎固め', 'ハンズオン', '最新情報', '深掘り'] },
  { topic: 'format', ask: '手を動かすハンズオン形式と、講義形式のどちらが好みですか。', chips: ['ハンズオン', '講義', 'どちらでもよい'] },
  { topic: 'days', ask: '参加できる日はいつですか。(例: 12/1 から 12/3)', chips: ['全日程', '12/1 だけ', '12/2 と 12/3'] },
  { topic: 'avoid', ask: '避けたいものはありますか。(例: スポンサーセッション、入門レベル)', chips: ['特になし', 'スポンサー', '入門'] },
];
export const TOPIC_JA: Record<Topic, string> = { topic: '知りたい分野', goal: '学ぶ目的 (基礎、ハンズオン、最新、深掘り)', format: 'ハンズオンか講義かの形式', days: '参加する日', avoid: '避けたいもの' };

/** Topics already settled by the current conditions or by something the user said (turns, summary, newest message). */
export function answeredTopics(input: PickerInput, state: Pick<ChatSessionState, 'summary' | 'turns'>, message: string): Set<Topic> {
  const said = [message, state.summary, ...state.turns.filter((t) => t.role === 'user').map((t) => t.text)].join('\n');
  const out = new Set<Topic>();
  if (input.tracks.length || input.keywords || TRACK_WORDS.some(([re]) => re.test(said)) || /[A-Z][A-Za-z0-9]{2,}/.test(said)) out.add('topic');
  if (/基礎|入門を|初心者|ハンズオン|手を動か|最新|深く|深掘り|ディープ|目的/.test(said)) out.add('goal');
  if (input.formats.length || /ハンズオン|手を動か|ワークショップ|ビルダーズ|講義|講演|聞くだけ|チョークトーク|ブレイクアウト|どちらでも/.test(said)) out.add('format');
  if (JSON.stringify(input.days) !== JSON.stringify(DEFAULT_INPUT.days) || /(?:^|[^\d])\d{1,2}\s*[\/月]\s*\d{1,2}|全日程|いつでも|日程/.test(said)) out.add('days');
  if (input.avoid || /避け|特になし|スポンサー/.test(said)) out.add('avoid');
  return out;
}

const sentencesOf = (t: string) => t.split(/(?<=[。？?！!])/).map((x) => x.trim()).filter(Boolean);
const isQuestion = (t: string) => /[？?]|ですか|ますか|ください|ましょうか|でしょうか|教えて/.test(t);
const topicOf = (t: string): Topic | undefined => {
  if (/目的|基礎固め|何を(?:学|得)/.test(t)) return 'goal';
  if (/形式|ハンズオン.*(講義|講演)|(講義|講演).*ハンズオン|手を動か/.test(t)) return 'format';
  if (/日程|何日|いつ|どの日|参加できる日|参加したい日|日にち/.test(t)) return 'days';
  if (/避け|苦手|除外/.test(t)) return 'avoid';
  if (/分野|サービス|トピック|テーマ|興味|学びたい|キーワード/.test(t)) return 'topic';
  return undefined;
};

/** The topic a reply asks about: the last sentence that is a question and names a known topic. */
export function askedTopic(reply: string): Topic | undefined {
  const q = sentencesOf(reply).filter(isQuestion);
  return q.length ? topicOf(q[q.length - 1]) : undefined;
}

const CLOSING = '聞きたいことは以上です。「おすすめを出して」を押すと今の条件で選びます。';

/** A model reply that asks about something already settled gets that question replaced by the next open one. */
export function dedupeQuestion(r: ModelReply, req: ChatRequest): ModelReply {
  const asked = askedTopic(r.reply);
  if (!asked || !answeredTopics(r.input, req.state, req.message).has(asked)) return r;
  const done = answeredTopics(r.input, req.state, req.message);
  const next = QUESTIONS.find((q) => !done.has(q.topic));
  const sentences = sentencesOf(r.reply);
  const firstQ = sentences.findIndex(isQuestion);
  const lead = sentences.slice(0, firstQ < 0 ? sentences.length : firstQ).join('');
  const reply = sanitizeText(`${lead}${next ? next.ask : CLOSING}`, CHAT_LIMITS.reply);
  return { ...r, reply, ready: next ? r.ready : true, quickReplies: next ? next.chips : [] };
}

/** Human readable Japanese description of the conditions, for the model. No field names or enum values. */
export function describeConditions(i: PickerInput): string {
  const jaDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const fmt = i.formats.map((f) => FORMATS.find((x) => x.id === f)?.ja ?? '').filter(Boolean);
  const goal = i.goal.map((g) => ({ basics: '基礎固め', handson: 'ハンズオンで手を動かす', latest: '最新情報', deep: '深掘り' })[g]).join('、') || '指定なし';
  const exp = i.experience.map((e) => ({ saa: 'SAA レベル', pro: 'プロフェッショナル レベル', expert: 'エキスパート' })[e]).join('、') || '指定なし';
  return [
    `経験: ${exp}`,
    `目的: ${goal}`,
    `分野: ${i.tracks.length ? i.tracks.map((t) => TRACKS[t]?.ja ?? '').filter(Boolean).join('、') : '未設定'}`,
    `キーワード: ${i.keywords || '未設定'}`,
    `形式: ${fmt.length ? fmt.join('、') : '未設定'}`,
    `参加日: ${i.days.length >= DAYS.length ? '全日程' : i.days.map(jaDay).join('、')}${JSON.stringify(i.days) === JSON.stringify(DEFAULT_INPUT.days) ? ' (初期値のまま)' : ''}`,
    `時間帯: ${i.timeFrom} から ${i.timeTo}`,
    `避けたいもの: ${i.avoid || '未設定'}`,
    `英語に不安: ${i.englishAnxiety ? 'あり' : 'なし'}`,
    `1 日の件数: ${i.perDay}`,
  ].join('\n');
}
const TRACK_WORDS: [RegExp, string][] = [
  [/生成\s*AI|Bedrock|機械学習|\bML\b|\bAI\b/i, 'AIM'],
  [/セキュリティ|IAM|\bSEC\b/i, 'SEC'],
  [/コンテナ|ECS|EKS/i, 'CON'],
  [/データベース|DynamoDB|RDS|Aurora/i, 'DAT'],
  [/サーバーレス|Lambda/i, 'SVS'],
  [/コスト/, 'COP'],
];

/** Small rule based reading of the message, used only when the model is unavailable. */
function ruleReadMessage(input: PickerInput, message: string): { input: PickerInput; changed: string[] } {
  const patch: Record<string, unknown> = {};
  const tracks = new Set(input.tracks);
  for (const [re, id] of TRACK_WORDS) if (re.test(message) && TRACKS[id]) tracks.add(id);
  if (tracks.size !== input.tracks.length) patch.tracks = [...tracks].slice(0, 6);
  if (/ハンズオン|手を動か|ワークショップ/.test(message)) Object.assign(patch, { goal: 'handson', formats: ['workshop', 'builders'] });
  else if (/講義|聞くだけ|講演/.test(message)) Object.assign(patch, { formats: ['breakout', 'chalk-talk'] });
  if (/基礎|入門を|初心者/.test(message) && !/避け|いらない|不要/.test(message)) patch.goal = 'basics';
  if (/最新/.test(message)) patch.goal = 'latest';
  if (/深く|ディープ/.test(message)) patch.goal = 'deep';
  const days: string[] = [];
  for (const m of message.matchAll(/(?:^|[^\d])(11|12)\s*[\/月]\s*(\d{1,2})/g)) {
    const d = `2026-${m[1]}-${m[2].padStart(2, '0')}`;
    if (/^2026-(11-(29|30)|12-0[1-4])$/.test(d) && !days.includes(d)) days.push(d);
  }
  if (days.length) patch.days = days;
  if (/スポンサー/.test(message) && /避け|いらない|不要|除/.test(message)) patch.avoid = [input.avoid, 'sponsored'].filter(Boolean).join(' ');
  return applyPatch(input, patch);
}

/**
 * Reply without the model: reads a few obvious words, then asks the next fixed question. The form values stay usable,
 * so the user can always press the recommend button.
 */
export function fallbackReply(req: ChatRequest, reason: 'llm' | 'cap' | 'limit' = 'llm'): ChatReply {
  const { state } = req;
  const read = ruleReadMessage(state.input, req.message);
  const n = state.turnCount;
  // Older turns that are about to leave the memory window are folded into the summary in plain text.
  const dropping = state.turns.length + 2 > CHAT_LIMITS.recentTurns ? state.turns.filter((t) => t.role === 'user').slice(0, 1) : [];
  const summary = sanitizeText([state.summary, ...dropping.map((t) => `ユーザー: ${t.text.slice(0, 80)}`)].filter(Boolean).join(' / '), CHAT_LIMITS.summary).slice(-CHAT_LIMITS.summary);
  if (reason === 'limit') {
    return { ok: true, reply: `この相談の発言回数が上限 (${CHAT_LIMITS.maxTurnCount} 回) に達しました。今の条件でおすすめを出すか、「新しい相談を始める」で最初からやり直してください。`, input: read.input, ready: true, quickReplies: [], summary: state.summary, mode: 'fallback', turnLimit: true, changed: [] };
  }
  const done = answeredTopics(read.input, state, req.message);
  const q = n >= QUESTIONS.length ? undefined : QUESTIONS.find((x) => !done.has(x.topic));
  const lead = reason === 'cap' ? '混み合っているため簡易モードで答えています。' : 'AI が使えないため簡易モードで答えています。';
  const reply = q ? `${lead}${read.changed.length ? '条件に反映しました。' : ''}${q.ask}` : `${lead}${read.changed.length ? '条件に反映しました。' : ''}聞きたいことは以上です。「おすすめを出して」を押すと今の条件で選びます。`;
  return { ok: true, reply: fixGlossary(sanitizeText(reply, CHAT_LIMITS.reply)), input: read.input, ready: !q, quickReplies: q ? q.chips : [], summary, mode: 'fallback', changed: read.changed };
}

// ---------- session memory (client side, pure part) ----------
export interface Memory {
  summary: string;
  turns: MemoryTurn[];
  turnCount: number;
}
export const emptyMemory = (): Memory => ({ summary: '', turns: [], turnCount: 0 });

/** Add one exchange. Older turns beyond the window are dropped: the server's returned summary already covers them. */
export function remember(m: Memory, userText: string, reply: string, summary: string): Memory {
  const turns = [...m.turns, { role: 'user' as const, text: sanitizeText(userText, CHAT_LIMITS.turnText) }, { role: 'assistant' as const, text: sanitizeText(reply, CHAT_LIMITS.turnText) }];
  return { summary: sanitizeText(summary, CHAT_LIMITS.summary), turns: turns.slice(-CHAT_LIMITS.recentTurns), turnCount: m.turnCount + 1 };
}

/** Parse what sessionStorage returned. Anything unexpected gives an empty memory. */
export function parseMemory(text: string | null): Memory {
  if (!text) return emptyMemory();
  try {
    const o: unknown = JSON.parse(text);
    if (!isObj(o)) return emptyMemory();
    const turns: MemoryTurn[] = [];
    if (Array.isArray(o.turns))
      for (const t of o.turns.slice(-CHAT_LIMITS.recentTurns)) if (isObj(t) && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text) turns.push({ role: t.role, text: sanitizeText(t.text, CHAT_LIMITS.turnText) });
    const tc = typeof o.turnCount === 'number' && Number.isInteger(o.turnCount) && o.turnCount >= 0 && o.turnCount <= 1000 ? o.turnCount : 0;
    return { summary: sanitizeText(o.summary, CHAT_LIMITS.summary), turns, turnCount: tc };
  } catch {
    return emptyMemory();
  }
}
