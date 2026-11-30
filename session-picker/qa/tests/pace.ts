import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The server counts requests per IP in fixed 10-minute windows (epoch seconds / 600) with a limit of 10.
// This file records what this suite has sent in the current window and sleeps until the next one when a test would exceed it.
const FILE = join(import.meta.dirname, '..', '.pace.json');
const LIMIT = 9; // server limit is 10; keep one spare in case something else (or a retry) used the window
const WINDOW_S = 600;
const nowS = () => Math.floor(Date.now() / 1000);
const winOf = (t: number) => Math.floor(t / WINDOW_S);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function read(): { win: number; n: number } {
  try {
    if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, 'utf8'));
  } catch {
    /* ignore */
  }
  return { win: 0, n: 0 };
}

/** Reserve `n` counted requests (every POST that reaches the counter: 200, 400, 429, lookup). `fresh` waits for a new window. */
export async function pace(n: number, fresh = false): Promise<void> {
  let s = read();
  const need = fresh ? LIMIT : n;
  if (s.win === winOf(nowS()) && s.n + need > LIMIT && s.n > 0) {
    const waitS = (winOf(nowS()) + 1) * WINDOW_S - nowS() + 3;
    console.log(`pace: ${s.n} requests already used in this window, waiting ${waitS}s`);
    await sleep(waitS * 1000);
  }
  s = read();
  const w = winOf(nowS());
  writeFileSync(FILE, JSON.stringify({ win: w, n: (s.win === w ? s.n : 0) + n }));
}
