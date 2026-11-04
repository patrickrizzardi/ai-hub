import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The token meter (modules/claude/tokenMeter.ts) under the pass that fills in every missing count
 * (library/tokenCounts.ts measureMissing), which the hub runs from boot on. The real meter and the
 * real pass run against a scratch database; only the CLI is replaced, by a fake whose every
 * session is refused the way the count endpoint refuses a bad token. High tier: a failure that
 * escapes as an unhandled rejection takes the whole hub down, and at boot it crash-loops.
 */

let db: ScratchDatabase;
let started = 0;

// Every session the meter starts is refused, as the CLI reports a token Anthropic turned down.
const refusingStartup = async (): Promise<unknown> => {
  started += 1;
  return {
    close: () => undefined,
    query: () => ({
      close: () => undefined,
      getContextUsage: async () => Promise.reject(new Error('authentication_failed')),
    }),
  };
};

beforeAll(async () => {
  db = await startScratchDatabase();
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...sdk, startup: refusingStartup }));
});

afterAll(async () => {
  await db.stop();
});

// Bug caught: the CLI prefix's measurement started and not awaited with the texts, so a refused
// token leaves its rejection unhandled and kills the process (the hub crash-looped at boot); a
// user with an account but no token, or no account at all, failing the whole pass instead of that
// one row; a refused token's row not reported as failed, so the worker never rests it.
test('a refused token, an account with no token and no account each fail only their own row', async () => {
  const { default: User } = await import('../database/models/User');
  const { default: Agent } = await import('../database/models/Agent');
  const { createAccount } = await import('../modules/secrets/accounts');
  const { measureMissing } = await import('../modules/library/tokenCounts');
  const agentOf = async (name: string, account: { token?: string } | null): Promise<string> => {
    const user = await User.create({ email: `${name}@test.local`, password: 'unused', name });
    if (account !== null) await createAccount(user.id, { name: 'Claude', ...account });
    const agent = await Agent.create({
      userId: user.id,
      name,
      definition: `You are ${name}.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      tools: [],
    });
    return `agents:${agent.id}`;
  };
  const refused = await agentOf('refused', { token: 'sk-ant-oat01-refused' });
  const tokenless = await agentOf('tokenless', {});
  const accountless = await agentOf('accountless', null);

  const unhandled: Array<unknown> = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const { failed } = await measureMissing();
    expect(failed.toSorted()).toEqual([refused, tokenless, accountless].toSorted());
    // a rejection nobody handled is reported once the current work drains
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  } finally {
    error.mockRestore();
    process.off('unhandledRejection', onUnhandled);
  }
  expect(unhandled).toEqual([]);
  // the refused one did reach the CLI: its definition and the prefix, each a session
  expect(started).toBe(2);
});
