import { afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';
import { seedSession } from './seeds';
import { settleHubWork } from './settleHubWork';

const PAST_THE_COUNTS_PUSH_DELAY_MS = 400;

let db: ScratchDatabase;
let userId: number;
let pausedSessionId: string;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'stop@test.local', password: 'unused', name: 'S' })).id;
  const accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  pausedSessionId = await seedSession(userId, accountId);
});

afterEach(async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher(() => undefined);
});

test('Medium: stopping the scratch database with a Pause all counts push waiting logs no closed-connection failure', async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  await import('../modules/sessions/pauseAll');
  const { pauseSession } = await import('../modules/sessions/pause');
  const { countsChanged } = await import('../modules/sessions/turnCounts');
  setRowUpdatePublisher(
    () => undefined,
    () => true,
  );
  await pauseSession(userId, pausedSessionId, { by: 'owner' });
  await settleHubWork();
  const errors = spyOn(console, 'error').mockImplementation(() => undefined);

  countsChanged(userId);
  await db.stop();
  await Bun.sleep(PAST_THE_COUNTS_PUSH_DELAY_MS);

  const pushFailures = errors.mock.calls.filter(
    ([message]) => message === 'Pushing the Pause all counts failed',
  );
  errors.mockRestore();
  expect(pushFailures).toEqual([]);
});
