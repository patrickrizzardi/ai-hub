import { expect, jest, spyOn, test } from 'bun:test';
import { keepWatching, watchFolder } from './fsWatch';

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

// Medium tier. Bug caught: a watch that cannot be armed or that errors going quiet, so the view it
// feeds goes stale with no log. It must do one full check of what it covered, log once, and arm again.
test('a watch that cannot be armed does one full check, logs once, and is armed again after the backoff', async () => {
  jest.useFakeTimers();
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    let checks = 0;
    const stop = keepWatching(
      'A test',
      watchFolder('/nonexistent-folder-for-the-fs-watch-test'),
      () => {
        checks += 1;
      },
    );
    await settle();
    expect(checks).toBe(1);
    jest.advanceTimersByTime(2_000);
    await settle();
    expect(checks).toBe(2);
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(checks).toBe(3);
    expect(logged).toHaveBeenCalledTimes(1);
    stop();
  } finally {
    jest.useRealTimers();
    logged.mockRestore();
  }
});
