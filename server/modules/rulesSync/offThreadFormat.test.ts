import { expect, test } from 'bun:test';
import { offThreadFormat } from './offThreadFormat';

// Bug caught: a repository's rule file that Prettier's markdown parser takes minutes or hours on
// (quadratic input, here 40 KB of `[`) stalling the hub's main thread, and with it every project's
// sync, instead of being refused at the time limit. High tier (untrusted input).
test('a file Prettier is slow on is refused at the limit without stalling the main thread', async () => {
  // the limit is far below the slow file's time and well above a cold worker's start, so the first
  // (fast) call is not at risk on a loaded runner
  const format = offThreadFormat(1_000);
  expect(await format('*a*  b', { filepath: 'x.md' })).toEqual({ ok: true, text: '_a_ b\n' });
  let mainTicks = 0;
  const ticker = setInterval(() => (mainTicks += 1), 50);
  const slow = await format('['.repeat(40_000), { filepath: 'x.md' });
  clearInterval(ticker);
  expect(slow.ok).toBe(false);
  expect(mainTicks).toBeGreaterThan(2);
  // the commit's later files are refused at once, not given the limit again
  const started = performance.now();
  expect((await format('ok', { filepath: 'x.md' })).ok).toBe(false);
  expect(performance.now() - started).toBeLessThan(100);
});
