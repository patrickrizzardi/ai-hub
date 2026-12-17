import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

let db: ScratchDatabase;
let running = 0;
let mostRunning = 0;
let started = 0;

const countingStartup = async (): Promise<unknown> => {
  started += 1;
  running += 1;
  mostRunning = Math.max(mostRunning, running);
  return {
    close: () => undefined,
    query: () => ({
      close: () => {
        running -= 1;
      },
      getContextUsage: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { categories: [{ id: 'system_prompt', tokens: 10 }] };
      },
    }),
  };
};

beforeAll(async () => {
  db = await startScratchDatabase();
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: countingStartup,
  }));
});

afterAll(async () => {
  await db.stop();
});

// Medium tier. Bug caught: a cold start booted one CLI per distinct text and hub-tool set at once
// (the Dell's load average reached 132), so the load grew with the number of agents.
test('measurement CLIs never run more than the cap at once, across texts and callers', async () => {
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const { measureTokens } = await import('../modules/claude/tokenMeter');
  const { MAX_CONCURRENT_MEASUREMENT_CLIS } = await import('../modules/claude/measurementSlots');
  const user = await User.create({ email: 'cap@test.local', password: 'unused', name: 'cap' });
  await createAccount(user.id, { name: 'Claude', token: 'sk-ant-oat01-fine' });
  const textsPerCaller = 8;
  const callers = 3;

  const answers = await Promise.all(
    Array.from({ length: callers }, async (_unused, caller) =>
      measureTokens(
        Array.from({ length: textsPerCaller }, (_text, i) => `text ${caller}-${i}`),
        user.id,
      ),
    ),
  );

  expect(answers.every((counts) => counts.length === textsPerCaller)).toBe(true);
  expect(started).toBe(callers * (textsPerCaller + 1));
  expect(mostRunning).toBe(MAX_CONCURRENT_MEASUREMENT_CLIS);
});
