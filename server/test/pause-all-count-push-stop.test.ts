import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';
import { settleHubWork } from './settleHubWork';

let db: ScratchDatabase;
let userId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  userId = (await User.create({ email: 'push@test.local', password: 'unused', name: 'P' })).id;
});

afterAll(async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher(() => undefined);
  await db.stop();
});

test('Medium: a Pause all counts push waiting when the hub stops queries the closed database', async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  await import('../modules/sessions/pauseAll');
  const { countsChanged } = await import('../modules/sessions/turnCounts');
  const pushed: Array<string> = [];
  setRowUpdatePublisher(
    (_user, message) => {
      if (message.type === 'rowUpdated') pushed.push(message.kind);
    },
    () => true,
  );

  countsChanged(userId);
  countsChanged(userId);
  await settleHubWork();

  expect(pushed).toEqual(['pauseAll']);
});
