import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 21 (the modelCalls usage table), over two users, each with an agent and a session, and
 * a RELEVANCE rule with a stored vector.
 */

interface Owner {
  user: number;
  agent: number;
  session: string;
}

// the first user's ids, and the second user's
const mine: Owner = { user: 0, agent: 0, session: '' };
const theirs: Owner = { user: 0, agent: 0, session: '' };

const seedOwner = async (q: Queries, into: Owner): Promise<void> => {
  const user = await newUser(q);
  const account = await newAccount(q, user);
  into.user = user;
  into.agent = await q.id(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort", "tools",
       "createdAt", "updatedAt")
     VALUES ($1, 'a', 'd', 'haiku', 'low', '{}', now(), now())`,
    [user],
  );
  into.session = await newSession(q, { accountId: account, userId: user });
  await q.rows(`UPDATE "sessions" SET "agentId" = $1 WHERE "id" = $2`, [into.agent, into.session]);
};

// Inserts a call; returns the constraint or error that refused it, or null.
const insertCall = async (
  q: Queries,
  {
    userId,
    agentId,
    sessionId,
    outcome = 'ok',
  }: {
    userId: number;
    agentId: number | null;
    sessionId: string | null;
    outcome?: string;
  },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "sessionId", "model", "outcome",
       "timeoutMs", "latencyMs", "ruleCount", "pickedRuleIds")
     VALUES ('relevance', $1, $2, $3, 'm', $4, 2500, 1200, 3, '{4,5}')`,
    [userId, agentId, sessionId, outcome],
  );

const step: Step = {
  seed: async (db) => {
    await seedOwner(db, mine);
    await seedOwner(db, theirs);
    await db.rows(
      `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt",
         "updatedAt", "embedding", "embeddingModel")
       VALUES ($1, 'relevant', 'd', 'c', '{"by":"RELEVANCE"}', now(), now(), '\\x00010203',
         'recipe-1')`,
      [mine.user],
    );
  },

  afterUp: async (db) => {
    const own = { userId: mine.user, agentId: mine.agent, sessionId: mine.session };
    await db.probe(async (q) => {
      // Bug caught: an outcome outside ok, timeout and error stored, which the summary's counts
      // would silently leave out.
      expect(await insertCall(q, { ...own, outcome: 'maybe' })).not.toBeNull();
      expect(await insertCall(q, { ...own, outcome: 'timeout' })).toBeNull();

      // Bug caught: a row naming another user's agent or session, so one user's usage lands in the
      // history of another's.
      expect(
        await insertCall(q, { userId: mine.user, agentId: theirs.agent, sessionId: null }),
      ).not.toBeNull();
      expect(
        await insertCall(q, { userId: mine.user, agentId: null, sessionId: theirs.session }),
      ).not.toBeNull();

      // Bug caught: deleting an agent or a session deleting the usage it caused (the spend history
      // is the user's), or nulling the row's userId with it, so the summary loses the call.
      const id = await q.id(
        `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "sessionId", "model", "outcome",
           "timeoutMs", "latencyMs", "ruleCount", "pickedRuleIds")
         VALUES ('relevance', $1, $2, $3, 'm', 'ok', 2500, 1200, 3, '{4,5}')`,
        [mine.user, mine.agent, mine.session],
      );
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [mine.session]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [mine.agent]);
      expect(
        await q.one(
          `SELECT "userId", "agentId", "sessionId", "pickedRuleIds" FROM "modelCalls" WHERE "id" = $1`,
          [id],
        ),
      ).toEqual({ userId: mine.user, agentId: null, sessionId: null, pickedRuleIds: [4, 5] });
    });
    // the second user's own call is accepted
    await db.probe(async (q) => {
      expect(
        await insertCall(q, {
          userId: theirs.user,
          agentId: theirs.agent,
          sessionId: theirs.session,
        }),
      ).toBeNull();
    });
  },

  // Bug caught: a down migration that fails or leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"modelCalls"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
