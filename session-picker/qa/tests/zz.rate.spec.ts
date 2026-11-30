import { expect, test } from '@playwright/test';
import { post } from './api';
import { pace } from './pace';

// Runs last: it uses up the IP window on purpose. Requests are invalid (400) so no model is called.
test('rate limit: the 11th request in a 10-minute window gets 429 with Retry-After', async ({ request }) => {
  test.setTimeout(15 * 60_000);
  await pace(11, true);
  const codes: number[] = [];
  let last: Awaited<ReturnType<typeof post>> | undefined;
  for (let i = 0; i < 12; i++) {
    last = await post(request, JSON.stringify({ tracks: ['NOPE'] }));
    codes.push(last.status);
    if (last.status === 429) break;
  }
  expect(codes.at(-1), codes.join(',')).toBe(429);
  expect(codes.slice(0, -1).every((c) => c === 400)).toBe(true);
  expect(codes.length).toBeLessThanOrEqual(11);
  expect(last!.json.error).toBe('rate_limited');
  expect(last!.json.retryAfterSec).toBeGreaterThan(0);
  expect(Number(last!.headers['retry-after'])).toBeGreaterThan(0);
});
