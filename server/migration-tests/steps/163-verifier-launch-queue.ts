import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, agent: 0, card: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'verifier queue owner');
    fixture.agent = await newAgent(db, fixture.user, 'verifier queue agent');
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
    await db.rows(
      `INSERT INTO "taskVerifications" ("userId", "taskId", "round", "agentId", "lens", "sessionId")
       VALUES ($1, $2, 1, $3, 'code', gen_random_uuid())`,
      [fixture.user, fixture.card, fixture.agent],
    );
  },

  // High: a default that gives a verification from before the migration a launch text or a lead,
  // which would make the hub start a session for a round that already ran
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "taskVerifications"
          WHERE "taskId" = $1 AND "leadSessionId" IS NULL AND "launchText" IS NULL`,
        [fixture.card],
      ),
    ).toBe(1);
  },

  // High: a down that leaves a column behind
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'taskVerifications' AND column_name IN ('leadSessionId', 'launchText')`,
      ),
    ).toBe(0);
  },
};

export default step;
