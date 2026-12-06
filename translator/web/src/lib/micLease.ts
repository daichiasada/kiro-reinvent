/**
 * A tiny "who has the microphone" notice between pages of this app (Issue #34). re:Voice (/voice/) is a separate
 * page bundle, so the notice travels over a BroadcastChannel (same origin, other tabs and windows). Only additive:
 * a caller that never acquires a lease behaves as before. The conversation listener yields when someone else holds
 * a lease and resumes when it is released.
 */
interface Msg {
  type: 'claim' | 'release' | 'ping';
  owner: string;
  id: string;
  /** The holder's own TTL for this claim (a hidden page declares a longer one: its timers are throttled). */
  ttl?: number;
}

interface Channel {
  postMessage(m: Msg): void;
  onmessage: ((e: { data: Msg }) => void) | null;
}

export interface MicLease {
  /** Marks the mic as in use by `owner`. Call the returned function when the mic is released (safe to call twice). */
  acquire(owner: string): () => void;
  /** Listens as `owner`: onBusy when another owner holds a lease, onFree when the last other lease is gone. Returns unsubscribe. */
  subscribe(owner: string, h: { onBusy(): void; onFree(): void }): () => void;
  /** Whether another owner currently holds a lease. */
  isBusy(owner: string): boolean;
  /** Re-sends this page's claims (the heartbeat; called by a timer while a lease is held). */
  beat(): void;
  /** Drops claims of other pages not refreshed within the TTL and tells subscribers (called by a timer while others hold). */
  sweep(): void;
}

/** A holder re-claims every HEARTBEAT_MS; a claim not refreshed for LEASE_TTL_MS is treated as gone (a killed page never sends release). */
export const HEARTBEAT_MS = 5000;
export const LEASE_TTL_MS = 16000;
/** A hidden page's timers can run once a minute or less (intensive throttling): it declares a TTL above that. */
export const HIDDEN_TTL_MS = 150000;
const MAX_TTL_MS = 300000;

export interface LeaseOptions {
  now?: () => number;
  ttlMs?: number;
  /** Timers for beat and sweep; omit in tests and call beat()/sweep() by hand. */
  timers?: { every(fn: () => void, ms: number): () => void };
  heartbeatMs?: number;
  /** The TTL this page declares in its claims (undefined: the receiver's default). */
  claimTtl?: () => number | undefined;
}

export function createMicLease(channel: Channel | null, opts: LeaseOptions = {}): MicLease {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? LEASE_TTL_MS;
  const hb = opts.heartbeatMs ?? HEARTBEAT_MS;
  const uid = () => Math.random().toString(36).slice(2);
  const mine = new Map<string, string>(); // lease id -> owner (this page)
  const others = new Map<string, { owner: string; at: number; ttl: number }>(); // lease id -> owner and last claim time (other pages)
  const subs = new Set<{ owner: string; busy: boolean; h: { onBusy(): void; onFree(): void } }>();

  const foreign = (owner: string) => {
    for (const o of others.values()) if (o.owner !== owner && now() - o.at < o.ttl) return true;
    for (const o of mine.values()) if (o !== owner) return true;
    return false;
  };
  let stopBeat: (() => void) | null = null;
  let stopSweep: (() => void) | null = null;
  const timers = () => {
    if (!opts.timers) return;
    if (mine.size && !stopBeat) stopBeat = opts.timers.every(() => beat(), hb);
    if (!mine.size && stopBeat) { stopBeat(); stopBeat = null; }
    if (others.size && !stopSweep) stopSweep = opts.timers.every(() => sweep(), hb);
    if (!others.size && stopSweep) { stopSweep(); stopSweep = null; }
  };
  const beat = () => {
    for (const [id, owner] of mine) channel?.postMessage({ type: 'claim', owner, id, ttl: opts.claimTtl?.() });
  };
  const sweep = () => {
    for (const [id, o] of others) if (now() - o.at >= o.ttl) others.delete(id);
    refresh();
  };
  const refresh = () => {
    timers();
    for (const s of subs) {
      const busy = foreign(s.owner);
      if (busy !== s.busy) {
        s.busy = busy;
        if (busy) s.h.onBusy();
        else s.h.onFree();
      }
    }
  };
  if (channel) {
    channel.onmessage = (e) => {
      const m = e.data;
      if (!m || typeof m.id !== 'string') return;
      if (m.type === 'claim') others.set(m.id, { owner: m.owner, at: now(), ttl: typeof m.ttl === 'number' && m.ttl > 0 ? Math.min(Math.max(m.ttl, ttl), MAX_TTL_MS) : ttl });
      else if (m.type === 'release') others.delete(m.id);
      else if (m.type === 'ping') beat();
      refresh();
    };
  }

  return {
    acquire(owner) {
      const id = uid();
      mine.set(id, owner);
      channel?.postMessage({ type: 'claim', owner, id, ttl: opts.claimTtl?.() });
      refresh();
      return () => {
        if (!mine.delete(id)) return;
        channel?.postMessage({ type: 'release', owner, id });
        refresh();
      };
    },
    subscribe(owner, h) {
      const s = { owner, busy: false, h };
      subs.add(s);
      channel?.postMessage({ type: 'ping', owner, id: uid() }); // holders answer with their claims
      s.busy = foreign(owner);
      if (s.busy) h.onBusy();
      return () => subs.delete(s);
    },
    isBusy: foreign,
    beat,
    sweep,
  };
}

const shared = createMicLease(
  (() => {
    try {
      return typeof BroadcastChannel === 'undefined' ? null : (new BroadcastChannel('reinvent-mic-lease') as unknown as Channel);
    } catch {
      return null;
    }
  })(),
  {
    claimTtl: () => (typeof document !== 'undefined' && document.hidden ? HIDDEN_TTL_MS : undefined),
    timers: {
      every(fn, ms) {
        const t = setInterval(fn, ms);
        return () => clearInterval(t);
      },
    },
  },
);

/** Holds the lease until the returned function is called, or until the page goes away. */
export function acquireMic(owner: string): () => void {
  const release = shared.acquire(owner);
  if (typeof window === 'undefined') return release;
  const off = () => {
    window.removeEventListener('pagehide', off);
    release();
  };
  window.addEventListener('pagehide', off);
  return off;
}
export const subscribeMicLease = shared.subscribe;
export const isMicBusy = shared.isBusy;

// Going to the background changes the TTL this page declares: say so at once, before its timers are throttled.
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => shared.beat());
