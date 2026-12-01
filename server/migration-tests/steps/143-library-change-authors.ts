import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 143 (libraryChangeAuthors, libraryChanges.clash), over a user with a pending rule update
 * by one agent, a rule update rejected earlier, and a second user's pending request. High tier
 * (migration; it backfills one author row per existing request and the keys keep a request's
 * authors the owner's own). A pure add plus a backfill: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here. The down drops the authors table and
 * the column, so every contribution beyond the one libraryChanges holds is lost (shown below).
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, pending: 0, rejected: 0, others: 0 };

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

const request = async (
  q: Queries,
  {
    userId,
    agentId,
    status,
    reason,
  }: { userId: number; agentId: number; status: string; reason: string },
): Promise<number> =>
  q.id(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "targetId", "base", "proposed", "reason", "status", "decidedAt")
     VALUES ($1, $2, 'rule', 'update', 1, $3, $3, $4, $5, CASE WHEN $5 = 'pending' THEN NULL ELSE now() END)`,
    [userId, agentId, RULE, reason, status],
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.pending = await request(db, {
      userId: fixture.user,
      agentId: fixture.agent,
      status: 'pending',
      reason: 'Tighten it',
    });
    fixture.rejected = await request(db, {
      userId: fixture.user,
      agentId: fixture.agent,
      status: 'rejected',
      reason: 'Earlier try',
    });
    fixture.others = await request(db, {
      userId: fixture.other,
      agentId: fixture.otherAgent,
      status: 'pending',
      reason: 'Theirs',
    });
  },

  // Bug caught (data integrity): a request left with no author row or with another's reason or
  // agent, a decided request skipped, a pending card that starts with a clash, an author row naming
  // another user's agent, a deleted agent taking the author row (or the request) with it, and a
  // deleted request leaving its authors behind.
  afterUp: async (db) => {
    const authors = await db.rows(
      `SELECT "changeId", "proposerAgentId", "reason", "askedAt" FROM "libraryChangeAuthors"
       WHERE "userId" = $1 ORDER BY "changeId"`,
      [fixture.user],
    );
    expect(authors).toEqual([
      {
        changeId: fixture.pending,
        proposerAgentId: fixture.agent,
        reason: 'Tighten it',
        askedAt: null,
      },
      {
        changeId: fixture.rejected,
        proposerAgentId: fixture.agent,
        reason: 'Earlier try',
        askedAt: null,
      },
    ]);
    expect(
      await db.count(`SELECT count(*) AS n FROM "libraryChanges" WHERE "clash" IS NOT NULL`),
    ).toBe(0);
    expect(
      await db.refusal(
        `INSERT INTO "libraryChangeAuthors" ("userId", "changeId", "proposerAgentId", "reason")
         VALUES ($1, $2, $3, 'x')`,
        [fixture.user, fixture.pending, fixture.otherAgent],
      ),
    ).toBe('libraryChangeAuthors_agent_fkey');
    await db.probe(async (q) => {
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(
        await q.count(
          `SELECT count(*) AS n FROM "libraryChangeAuthors" WHERE "changeId" = $1 AND "proposerAgentId" IS NULL`,
          [fixture.pending],
        ),
      ).toBe(1);
      await q.rows(`DELETE FROM "libraryChanges" WHERE "id" = $1`, [fixture.pending]);
      expect(
        await q.count(`SELECT count(*) AS n FROM "libraryChangeAuthors" WHERE "changeId" = $1`, [
          fixture.pending,
        ]),
      ).toBe(0);
    });
    // a second contribution to the pending card, so the down has something beyond the first to lose
    await db.rows(
      `INSERT INTO "libraryChangeAuthors" ("userId", "changeId", "proposerAgentId", "reason")
       VALUES ($1, $2, $3, 'Second author')`,
      [fixture.user, fixture.pending, fixture.agent],
    );
  },

  // Bug caught: a down that deletes requests with their authors, or leaves the table or the column.
  afterDown: async (db) => {
    expect(
      await db.count(`SELECT count(*) AS n FROM "libraryChanges" WHERE "userId" = $1`, [
        fixture.user,
      ]),
    ).toBe(2);
    expect(
      await db.count(
        `SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'libraryChangeAuthors'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'libraryChanges' AND column_name = 'clash'`,
      ),
    ).toBe(0);
  },
};

export default step;
