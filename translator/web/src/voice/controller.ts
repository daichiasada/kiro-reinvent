// re:Voice state machine (no React). One command at a time:
// idle -> listening -> thinking (interpret) -> executing -> speaking -> idle,
// with confirm for destructive actions, one clarify retry, and error.
// The UI subscribes to snapshots; the screen button and the headset buttons call the same methods.
import { errorMessage } from '../lib/aws';
import { logVoice, replyOutcome } from '../lib/oplog/voiceLog';
import { listProfiles } from '../lib/team';
import { speakAsync, stopSpeaking } from '../lib/tts';
import { deleteMemo, explainCamera, lastMemo, memoSnippet, nextSession, openFloor, saveMemo, signOut, whereColleague, type CameraUpdate, type FloorResult } from './actions';
import { earcon } from './earcon';
import { interpret, quickLocal, type VoiceAction } from './intent';
import { proposedDestructive } from './intentRules';
import { listenOnce } from './listen';
import { resumeLoop, updateSession, type HeadsetAction } from './mediaSession';
import { IDLE_STOP_MS, TranslateMode, type TranslateView } from './translateMode';

export type VoiceState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'confirm' | 'error';

export const STATE_TEXT: Record<VoiceState, string> = {
  idle: '待機中',
  listening: '聞き取り中',
  thinking: '考え中',
  speaking: '話し中',
  confirm: '確認待ち',
  error: 'エラー',
};

export interface Turn {
  id: string;
  at: number;
  heard: string;
  action: string;
  reply: string;
  failed?: boolean;
}

export interface CameraView {
  stream?: MediaStream;
  image?: string;
  text: string;
  question: string;
}

export interface Snapshot {
  state: VoiceState;
  /** Japanese error text while state is error. */
  error?: string;
  /** Live partial transcript of the current utterance. */
  partial: string;
  /** Newest first, at most 50 (React state only, not stored). */
  turns: Turn[];
  floor?: FloorResult;
  camera?: CameraView;
  translate: TranslateView;
}

const MAX_TURNS = 50;

export const ACTION_LABEL: Record<VoiceAction['kind'], string> = {
  nextSession: '次のセッション',
  openFloor: 'フロアマップ',
  startTranslate: '翻訳を開始',
  stopTranslate: '翻訳を停止',
  saveMemo: 'メモを保存',
  whereColleague: '同僚の位置',
  explainCamera: 'カメラで説明',
  deleteLastMemo: '最後のメモを削除',
  signOut: 'サインアウト',
  clarify: '聞き返し',
  none: '操作なし',
};

const NONE_REPLY = 'アプリへの指示ではないようです。';
const UNKNOWN_REPLY = 'すみません、分かりませんでした。';
const CANCELLED = 'キャンセルしました。';
const TRANSLATE_FAILED = '音声認識につながらないため、翻訳が止まりました。もう一度始めるには、ボタンを押して話してください。';
const TRANSLATE_IDLE = `英語が ${IDLE_STOP_MS / 60_000} 分間聞こえなかったので、翻訳を止めました。`;

class Cancelled extends Error {}

export class VoiceController {
  private snap: Snapshot;
  private listeners = new Set<(s: Snapshot) => void>();
  private abort?: AbortController;
  private busy = false;
  private lastHeard = '';
  private colleagues: string[] = [];
  private colleaguesAt = 0;
  readonly translator: TranslateMode;

  constructor() {
    this.translator = new TranslateMode(
      (translate) => this.patch({ translate }),
      (reason) => {
        void resumeLoop();
        if (reason?.kind === 'error') {
          // A hands-free user cannot see the screen: say that the mode ended, not just go quiet.
          this.addTurn({ heard: '(翻訳モード)', action: ACTION_LABEL.stopTranslate, reply: TRANSLATE_FAILED, failed: true });
          this.patch({ state: 'error', error: `${TRANSLATE_FAILED}${reason.message}`, partial: '' });
          void earcon('error');
          void speakAsync(TRANSLATE_FAILED, 'ja-JP').catch(() => undefined);
          return;
        }
        this.patch({ state: 'idle', partial: '' });
        if (reason?.kind === 'idle') {
          this.addTurn({ heard: '(翻訳モード)', action: ACTION_LABEL.stopTranslate, reply: TRANSLATE_IDLE });
          void speakAsync(TRANSLATE_IDLE, 'ja-JP').catch(() => undefined);
        }
      },
    );
    this.snap = { state: 'idle', partial: '', turns: [], translate: this.translator.view };
  }

  get snapshot() {
    return this.snap;
  }

  subscribe(fn: (s: Snapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private patch(p: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...p };
    const s = this.snap;
    const translating = s.translate.active;
    const label = translating ? (s.translate.replying ? '返事を聞き取り中' : '翻訳中') : STATE_TEXT[s.state];
    updateSession(label, translating || s.state !== 'idle');
    this.listeners.forEach((fn) => fn(s));
  }

  private addTurn(t: Omit<Turn, 'id' | 'at'>) {
    const turn: Turn = { id: crypto.randomUUID(), at: Date.now(), ...t };
    this.patch({ turns: [turn, ...this.snap.turns].slice(0, MAX_TURNS) });
  }

  // ---------- entry points ----------
  /** The big screen button. */
  primary() {
    if (this.snap.translate.active) return this.translator.stop();
    if (this.busy) return this.cancel();
    void this.run();
  }

  /** Headset buttons (Media Session). */
  headset(a: HeadsetAction) {
    if (this.snap.translate.active) {
      // In translation mode a single press is "my reply", a double press ends the mode.
      if (a === 'press') return void this.translator.reply();
      return this.translator.stop();
    }
    if (a === 'stop') return this.cancel();
    if (this.busy) return this.cancel();
    void this.run();
  }

  cancel() {
    this.abort?.abort();
    stopSpeaking();
  }

  /** Re-sends the state to the media notification (after the headset switch is turned on). */
  syncSession() {
    this.patch({});
  }

  dismiss(what: 'floor' | 'camera') {
    this.patch({ [what]: undefined });
  }

  // ---------- one command ----------
  private async run() {
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    try {
      this.lastHeard = '';
      const heard = await this.listen(ac.signal);
      if (!heard) {
        this.patch({ state: 'idle', partial: '' });
        return;
      }
      this.lastHeard = heard;
      await this.handle(heard, ac.signal);
      if (!this.snap.translate.active) this.patch({ state: 'idle', partial: '' });
    } catch (err) {
      if (err instanceof Cancelled || ac.signal.aborted) {
        this.patch({ state: 'idle', partial: '' });
      } else {
        const msg = errorText(err);
        this.patch({ state: 'error', error: msg, partial: '' });
        if (this.lastHeard) logVoice({ heard: this.lastHeard, action: 'unknown', label: '不明な操作', result: 'failed', reply: msg });
        // The command is over: a press while the error is being spoken starts a new one, as the button
        // label (タップして話す) says, instead of only cutting the message short.
        this.busy = false;
        this.abort = undefined;
        void earcon('error');
        await speakAsync(`エラーが起きました。${msg.length > 40 ? '' : msg}`, 'ja-JP').catch(() => undefined);
      }
    } finally {
      if (this.abort === ac) {
        this.busy = false;
        this.abort = undefined;
      }
      void resumeLoop();
    }
  }

  private async listen(signal: AbortSignal, state: VoiceState = 'listening'): Promise<string> {
    this.patch({ state, partial: '', error: undefined });
    const text = await listenOnce({ timeoutMs: 8000, signal, onPartial: (partial) => this.patch({ partial }) });
    if (signal.aborted) throw new Cancelled();
    this.patch({ partial: text });
    return text;
  }

  private async say(text: string, signal: AbortSignal) {
    if (signal.aborted) throw new Cancelled();
    this.patch({ state: 'speaking' });
    await speakAsync(text, 'ja-JP');
    if (signal.aborted) throw new Cancelled();
  }

  private async context() {
    if (Date.now() - this.colleaguesAt > 5 * 60_000) {
      try {
        this.colleagues = (await listProfiles()).map((p) => p.name).slice(0, 30);
        this.colleaguesAt = Date.now();
      } catch {
        // names are optional context
      }
    }
    return { translating: this.snap.translate.active, colleagues: this.colleagues };
  }

  private async handle(heard: string, signal: AbortSignal) {
    this.patch({ state: 'thinking' });
    let action = await interpret(heard, await this.context(), signal);
    let utterance = heard;

    if (action.kind === 'clarify') {
      const proposal = proposedDestructive(action.question);
      if (proposal) {
        // "メモを全部消して" -> the model asks "最後のメモを削除しますか?". Go straight to the
        // spoken confirmation of that action, so the following はい is understood.
        this.addTurn({ heard, action: ACTION_LABEL.clarify, reply: action.question });
        action = { kind: proposal };
      } else {
        this.addTurn({ heard, action: ACTION_LABEL.clarify, reply: action.question });
        await this.say(action.question, signal);
        const answer = await this.listen(signal);
        if (!answer) return this.finishTurn('(聞き取れませんでした)', 'none', UNKNOWN_REPLY, signal);
        utterance = `${heard} ${answer}`;
        this.patch({ state: 'thinking' });
        action = await interpret(utterance, await this.context(), signal);
        if (action.kind === 'clarify') {
          const p2 = proposedDestructive(action.question);
          if (!p2) return this.finishTurn(answer, 'clarify', UNKNOWN_REPLY, signal);
          action = { kind: p2 };
        }
        heard = answer;
      }
    }

    if (action.kind === 'clarify') return this.finishTurn(heard, 'clarify', UNKNOWN_REPLY, signal);
    if (action.kind === 'deleteLastMemo' || action.kind === 'signOut') return this.confirm(heard, action.kind, signal);
    if (action.kind === 'none') return this.finishTurn(heard, 'none', NONE_REPLY, signal);

    const wasTranslating = this.snap.translate.active;
    const reply = await this.execute(action, signal);
    await this.finishTurn(heard, action.kind, reply, signal, action.kind === 'saveMemo' ? Date.now() : undefined);
    if (action.kind === 'startTranslate' && !wasTranslating) {
      await this.translator.start();
      this.patch({ state: 'listening', partial: '' });
    }
  }

  private async finishTurn(heard: string, kind: VoiceAction['kind'], reply: string, signal: AbortSignal, memoAt?: number) {
    this.addTurn({ heard, action: ACTION_LABEL[kind], reply });
    logVoice({
      heard, action: kind === 'none' ? 'unknown' : kind, label: kind === 'none' ? '不明な操作' : ACTION_LABEL[kind],
      result: kind === 'clarify' ? 'asked' : kind === 'none' ? 'failed' : replyOutcome(reply), reply, ...(memoAt && replyOutcome(reply) === 'executed' ? { memoAt } : {}),
    });
    this.lastHeard = ''; // this command is logged: a later error must not log it again
    await this.say(reply, signal);
  }

  /** Only a spoken はい runs a destructive action; いいえ, anything else or silence cancels. */
  private async confirm(heard: string, kind: 'deleteLastMemo' | 'signOut', signal: AbortSignal) {
    let question: string;
    let memo;
    if (kind === 'deleteLastMemo') {
      memo = await lastMemo();
      if (!memo) return this.finishTurn(heard, kind, '削除できるメモがありません。', signal);
      question = `最後のメモ「${memoSnippet(memo)}」を削除します。よろしいですか? はい か いいえ で答えてください。`;
    } else {
      question = 'サインアウトします。よろしいですか? はい か いいえ で答えてください。';
    }
    this.patch({ state: 'confirm', partial: '' });
    await speakAsync(question, 'ja-JP');
    if (signal.aborted) throw new Cancelled();
    const answer = await this.listen(signal, 'confirm');
    const yes = quickLocal(answer) === 'yes';
    if (!yes) {
      this.addTurn({ heard: `${heard} / ${answer || '(返事なし)'}`, action: `${ACTION_LABEL[kind]} (取り消し)`, reply: CANCELLED });
      logVoice({ heard: `${heard} / ${answer || '(返事なし)'}`, action: kind, label: ACTION_LABEL[kind], result: 'cancelled', reply: CANCELLED });
      return this.say(CANCELLED, signal);
    }
    if (kind === 'deleteLastMemo') {
      const reply = await deleteMemo(memo!);
      return this.finishTurn(`${heard} / ${answer}`, kind, reply, signal);
    }
    // はい was accepted: sign out even if the user presses during the spoken confirmation, so the
    // history and the voice never report a sign-out that did not happen. Polly still needs the
    // session, so the short confirmation is spoken first and its cancel only cuts the speech.
    this.addTurn({ heard: `${heard} / ${answer}`, action: ACTION_LABEL.signOut, reply: 'サインアウトしました。' });
    logVoice({ heard: `${heard} / ${answer}`, action: 'signOut', label: ACTION_LABEL.signOut, result: 'executed', reply: 'サインアウトしました。' });
    this.patch({ state: 'speaking' });
    try {
      await speakAsync('サインアウトしました。', 'ja-JP').catch(() => undefined);
    } finally {
      await signOut();
    }
  }

  private async execute(action: Exclude<VoiceAction, { kind: 'clarify' | 'none' | 'deleteLastMemo' | 'signOut' }>, signal: AbortSignal): Promise<string> {
    switch (action.kind) {
      case 'nextSession':
        return nextSession();
      case 'openFloor': {
        const { reply, result } = await openFloor(action.venueId, action.floor);
        this.patch({ floor: result, camera: undefined });
        return reply;
      }
      case 'startTranslate':
        // The mic for English opens after this reply has been spoken (see handle()).
        if (this.snap.translate.active) return 'すでに翻訳しています。';
        return '翻訳を始めます。英語を日本語にしてイヤホンで読み上げます。返事をするときは、ボタンを 1 回押して日本語で話してください。';
      case 'stopTranslate':
        if (!this.snap.translate.active) return '翻訳はしていません。';
        this.translator.stop();
        return '翻訳を止めました。';
      case 'saveMemo':
        return saveMemo(action.text);
      case 'whereColleague':
        return whereColleague(action.name);
      case 'explainCamera': {
        const question = action.question ?? 'これは何ですか?';
        this.patch({ camera: { question, text: '' }, floor: undefined });
        const update = (u: CameraUpdate) => {
          const cur = this.snap.camera ?? { question, text: '' };
          this.patch({ camera: { ...cur, ...u, text: u.text ?? cur.text } });
        };
        return explainCamera(action.question, update, signal);
      }
    }
  }
}

function errorText(err: unknown): string {
  if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
    return 'マイクまたはカメラの使用が許可されていません。ブラウザの設定で許可してください。';
  }
  if (err instanceof DOMException && err.name === 'NotFoundError') return 'マイクまたはカメラが見つかりません。';
  const name = (err as { name?: string })?.name ?? '';
  if (/AccessDenied/i.test(name)) return 'この操作をする権限がありません。';
  if (err instanceof TypeError && /fetch|network/i.test(err.message)) return 'ネットワークにつながりません。';
  return errorMessage(err);
}
