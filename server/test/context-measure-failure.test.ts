import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * The breakdown's measured constants (claude/context/contextConstants.ts) when the CLI cannot count
 * tokens. Only the CLI is replaced, by one that answers the way the real one does when its
 * token-count call fails (a refused token, an unreachable API; reproduced against a fake count
 * endpoint answering 401): no error, only the buffer and free-space rows. Medium tier: GET /agents
 * took about 6 s because every request booted the CLI again for each constant.
 */

let db: ScratchDatabase;
let started = 0;
// the row the fake CLI reports besides the always present ones; none is a failed count
let countedRow: { id: string; tokens: number } | null = null;

const failedCountUsage = {
  categories: [
    { id: 'autocompact_buffer', tokens: 33000 },
    { id: 'free_space', tokens: 967000 },
  ],
};

const countlessStartup = async (): Promise<unknown> => {
  started += 1;
  return {
    close: () => undefined,
    query: () => ({
      close: () => undefined,
      getContextUsage: async () => ({
        categories:
          countedRow === null
            ? failedCountUsage.categories
            : [...failedCountUsage.categories, countedRow],
      }),
    }),
  };
};

beforeAll(async () => {
  db = await startScratchDatabase();
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: countlessStartup,
  }));
});

afterAll(async () => {
  await db.stop();
});

// Bug caught: a failed count was reported as the unrelated "no system_prompt row", and a failed
// measurement was retried by every breakdown request (one CLI boot per constant, seconds each)
// instead of once per retry window, with the failure still visible as null counts.
test('a failed count is named, reported as null and not measured again by the next requests', async () => {
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const { measureTokens } = await import('../modules/claude/tokenMeter');
  const { measureFixed } = await import('../modules/claude/context/contextConstants');
  const user = await User.create({ email: 'count@test.local', password: 'unused', name: 'count' });
  await createAccount(user.id, { name: 'Claude', token: 'sk-ant-oat01-refused' });
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await expect(measureTokens(['text'], user.id)).rejects.toThrow(/token-count call failed/);

    const first = await measureFixed(['one text'], user.id);
    expect(first.of('one text')).toBeNull();
    expect(first.breakTokens).toBeNull();
    const startedByFirstRequest = started;

    const second = await measureFixed(['one text'], user.id);
    await measureFixed(['another text'], user.id);
    expect(second.of('one text')).toBeNull();
    expect(started).toBe(startedByFirstRequest);
  } finally {
    error.mockRestore();
  }
});

// Bug caught: a kept hub-tools count answered without a CLI yet ended the pause a failed text
// measurement had started, so every request booted the CLI again.
test('a kept hub-tools count does not end the pause a failed measurement started', async () => {
  const { default: User } = await import('../database/models/User');
  const { createAccount } = await import('../modules/secrets/accounts');
  const { measureFixed, measureHubTools } = await import(
    '../modules/claude/context/contextConstants'
  );
  const user = await User.create({ email: 'kept@test.local', password: 'unused', name: 'kept' });
  await createAccount(user.id, { name: 'Claude', token: 'sk-ant-oat01-refused' });
  const limits = { toolTimeoutMs: 120_000, waitMs: 100_000 };
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    countedRow = { id: 'mcp_tools', tokens: 500 };
    expect(await measureHubTools(['mcp__hub__list_notes'], limits, user.id)).toBe(500);
    countedRow = null;

    await measureFixed(['kept text'], user.id);
    expect(await measureHubTools(['mcp__hub__list_notes'], limits, user.id)).toBe(500);
    const startedByFirstRequest = started;

    await measureFixed(['kept text'], user.id);
    expect(started).toBe(startedByFirstRequest);
  } finally {
    error.mockRestore();
  }
});
