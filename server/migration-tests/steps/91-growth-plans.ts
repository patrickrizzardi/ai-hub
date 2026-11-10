import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 91 (the owner's spend cap on orgSettings; the parent plan and line of a planning
 * session), over an org settings row and a planning session from before it. High tier (migration;
 * money; data integrity): an old row must read as no cap (0), a cap above 0 must not stand without
 * its currency and period, a negative cap or a lower-case currency is refused, a session cannot name
 * another user's plan as its parent, a parent cannot stand without its line, and deleting the parent
 * leaves the session in place with its line. A pure add: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here.
 */

const fixture = { owner: 0, other: 0, mine: 0, theirs: 0, session: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    await db.rows(`INSERT INTO "orgSettings" ("userId") VALUES ($1)`, [fixture.owner]);
    const plan = `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, $3)`;
    fixture.mine = await db.id(plan, [fixture.owner, await newProject(db, fixture.owner), 'goal']);
    fixture.theirs = await db.id(plan, [
      fixture.other,
      await newProject(db, fixture.other),
      'theirs',
    ]);
    fixture.session = await db.id(
      `INSERT INTO "planSessions" ("userId", "sequence") VALUES ($1, 'rapid')`,
      [fixture.owner],
    );
  },

  // Bug caught: an old org row reading as a cap above zero (spend allowed the owner never set), a
  // cap stored without its currency or period, a negative cap, a session linked to another user's
  // plan or to a parent with no line, or a parent's delete that takes the session with it.
  afterUp: async (db) => {
    const { owner, mine, theirs, session } = fixture;
    expect(
      await db.rows(
        `SELECT "spendCapCents"::int AS "spendCapCents", "spendCapCurrency", "spendCapPeriod" FROM "orgSettings"
          WHERE "userId" = $1`,
        [owner],
      ),
    ).toEqual([{ spendCapCents: 0, spendCapCurrency: null, spendCapPeriod: null }]);
    expect(
      await db.rows(`SELECT "parentPlanId", "lineKey" FROM "planSessions" WHERE "id" = $1`, [
        session,
      ]),
    ).toEqual([{ parentPlanId: null, lineKey: null }]);
    const cap = `UPDATE "orgSettings" SET "spendCapCents" = $2, "spendCapCurrency" = $3,
                   "spendCapPeriod" = $4 WHERE "userId" = $1`;
    const link = `UPDATE "planSessions" SET "parentPlanId" = $2, "lineKey" = $3 WHERE "id" = $1`;
    await db.probe(async (q) => {
      expect(await q.refusal(cap, [owner, 50000, null, 'month'])).toBe(
        'orgSettings_spendCap_complete',
      );
      expect(await q.refusal(cap, [owner, -1, 'USD', 'month'])).toBe('orgSettings_spendCap_check');
      expect(await q.refusal(cap, [owner, 100, 'usd', 'month'])).toBe(
        'orgSettings_spendCapCurrency_check',
      );
      expect(await q.refusal(cap, [owner, 100, 'USD', 'daily'])).toBe(
        'orgSettings_spendCapPeriod_check',
      );
      expect(await q.refusal(cap, [owner, 50000, 'USD', 'month'])).toBeNull();
      expect(await q.refusal(link, [session, theirs, 'L1'])).toBe('planSessions_parentPlan_fkey');
      expect(await q.refusal(link, [session, mine, null])).toBe('planSessions_line_check');
      expect(await q.refusal(link, [session, mine, 'L1'])).toBeNull();
      await q.rows(`DELETE FROM "boardPlans" WHERE "id" = $1`, [mine]);
      expect(
        await q.rows(`SELECT "parentPlanId", "lineKey" FROM "planSessions" WHERE "id" = $1`, [
          session,
        ]),
      ).toEqual([{ parentPlanId: null, lineKey: 'L1' }]);
    });
  },

  // Bug caught: a rollback that leaves a column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE (table_name = 'orgSettings' AND column_name LIKE 'spendCap%')
             OR (table_name = 'planSessions' AND column_name IN ('parentPlanId', 'lineKey'))`,
      ),
    ).toBe(0);
  },
};

export default step;
