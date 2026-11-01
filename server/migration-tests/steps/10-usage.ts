import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 10 (usage, one row per model response), over an account and a session (written as
 * sessions stood then, before they had an owner).
 */

const fixture = { account: 0, session: '' };

const insertUsage = async (q: Queries, resultUuid: string, model: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "usage" ("accountId", "sessionId", "model", "resultUuid", "inputTokens",
       "outputTokens", "cacheReadTokens", "cacheCreationTokens", "costMicros", "thinkingTokens",
       "webSearchRequests", "durationMs", "durationApiMs", "numTurns", "isError", "createdAt")
     VALUES ($1, $2, $3, $4, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1, false, now())`,
    [fixture.account, fixture.session, model, resultUuid],
  );

const step: Step = {
  seed: async (db) => {
    fixture.account = await newAccount(db, await newUser(db, 'usage'));
    fixture.session = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "sessions" ("id", "accountId", "createdAt", "updatedAt") VALUES ($1, $2, now(), now())`,
      [fixture.session, fixture.account],
    );
  },

  // Bug caught: a retried write of one response counted twice (the unique index missing, or on
  // resultUuid alone, so a response's rows for two models collide), or a usage row for a model
  // the hub does not know.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const result = crypto.randomUUID();
      expect(await insertUsage(q, result, 'sonnet')).toBeNull();
      expect(await insertUsage(q, result, 'sonnet')).toBe('usage_result_uuid_model');
      expect(await insertUsage(q, result, 'haiku')).toBeNull();
      expect(await insertUsage(q, crypto.randomUUID(), 'gpt')).toBe('usage_model_check');
    });
  },
};

export default step;
