// Short tones so the user knows, without looking, when re:Voice starts and stops listening.
// Generated with WebAudio (two 90 ms sine notes), so no audio file ships with the app.
let ctx: AudioContext | undefined;

export type Earcon = 'start' | 'end' | 'error';

const NOTES: Record<Earcon, [number, number]> = {
  start: [660, 880], // rising: "now listening"
  end: [880, 660], // falling: "done listening"
  error: [330, 330],
};

export function earcon(kind: Earcon): Promise<void> {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime + 0.02;
    NOTES[kind].forEach((freq, i) => {
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = t0 + i * 0.11;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(t);
      osc.stop(t + 0.1);
    });
    // Resolve after the tones, so the start tone is not picked up by the mic.
    return new Promise((r) => setTimeout(r, 260));
  } catch {
    return Promise.resolve();
  }
}
