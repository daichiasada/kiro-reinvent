import { finishOp, startOp, updateOp } from './log';
import { HEARTBEAT_MS, type TranslateData } from './types';

/** Logs one translate-mode session (voice/translateMode.ts). Every method is safe to call and never throws. */
export class TranslateLog {
  private id = '';
  private d: TranslateData = { speed: 'balanced', earphone: false, heard: 0, replies: 0, convIds: [] };
  private timer?: ReturnType<typeof setInterval>;
  private hide = () => this.flush();

  begin(speed: TranslateData['speed'], earphone: boolean) {
    try {
      this.end();
      this.d = { speed, earphone, heard: 0, replies: 0, convIds: [] };
      this.id = startOp('translate', this.d);
      this.timer = setInterval(() => this.flush(), HEARTBEAT_MS);
      window.addEventListener('pagehide', this.hide);
    } catch { /* ignore */ }
  }

  /** Speed changes mid-session keep the last value; earphones count as used once switched on. */
  settings(speed: TranslateData['speed'], earphone: boolean) {
    if (!this.id) return;
    this.d = { ...this.d, speed, earphone: this.d.earphone || earphone };
  }

  line(kind: 'heard' | 'reply', convId: string) {
    if (!this.id) return;
    if (kind === 'heard') this.d.heard++;
    else this.d.replies++;
    if (!this.d.convIds.includes(convId)) this.d.convIds = [...this.d.convIds, convId];
  }

  private flush() {
    if (this.id) updateOp(this.id, this.d);
  }

  end(reason?: string) {
    try {
      if (!this.id) return;
      clearInterval(this.timer);
      window.removeEventListener('pagehide', this.hide);
      finishOp(this.id, { ...this.d, ...(reason ? { reason } : {}) });
    } catch { /* ignore */ }
    this.id = '';
  }
}
