import { afterEach, expect, spyOn, test } from 'bun:test';
import { hasListener, setRowUpdatePublisher } from '../modules/library/rowUpdated';

afterEach(() => {
  setRowUpdatePublisher(() => undefined);
});

// Bug: an audience function that threw was swallowed with no trace, so a broken check read as
// "someone listens" on every push and nobody could tell. It still counts as listened to, and the
// error is logged. Tier: Low (a log line beside a safe default), named by the parked entry "The
// push audience check can leave a fresh page stale".
test('an audience that throws counts as listening and its error is logged', () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const failure = new Error('audience broke');
    setRowUpdatePublisher(
      () => undefined,
      () => {
        throw failure;
      },
    );
    expect(hasListener(7)).toBe(true);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]).toContain(failure);
  } finally {
    logged.mockRestore();
  }
});
