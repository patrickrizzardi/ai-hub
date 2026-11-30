import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 130 (retires the live sub-agents of retired top leads). High tier (migration; it
 * rewrites about two thousand rows of the live data): every live session below a retired top lead,
 * at any depth, is retired; a live lead's sub-agents, a handed-over session and what is below it,
 * and the sessions already retired are left as they are; updatedAt stays; and the down restores
 * exactly the rows up changed, not a session retired by hand.
 */

const fixture = {
  retiredLead: '',
  child: '',
  grandchild: '',
  alreadyRetiredChild: '',
  handedOver: '',
  belowHandedOver: '',
  liveLead: '',
  liveLeadChild: '',
  otherUserLead: '',
  otherUserChild: '',
};

const stateOf = `SELECT "retired", "updatedAt" FROM "sessions" WHERE "id" = $1`;

const step: Step = {
  declares: {
    columns: {
      'sessions.retired': 'live sub-agents of a retired top lead are retired, as the cascade does',
    },
  },

  seed: async (db) => {
    const user = await newUser(db, 'retire-backfill');
    const account = await newAccount(db, user);
    const make = async (parent: string | null, extra = ''): Promise<string> => {
      const id = await newSession(db, { accountId: account, userId: user });
      await db.rows(
        `UPDATE "sessions" SET "parentSessionId" = $2 ${extra}, "updatedAt" = '2026-01-01'
         WHERE "id" = $1`,
        [id, parent],
      );
      return id;
    };
    fixture.retiredLead = await make(null, ', "retired" = true');
    fixture.child = await make(fixture.retiredLead);
    fixture.grandchild = await make(fixture.child);
    fixture.alreadyRetiredChild = await make(fixture.retiredLead, ', "retired" = true');
    fixture.handedOver = await make(fixture.retiredLead, ', "handedOver" = true');
    fixture.belowHandedOver = await make(fixture.handedOver);
    fixture.liveLead = await make(null);
    fixture.liveLeadChild = await make(fixture.liveLead);
    const other = await newUser(db, 'retire-backfill-other');
    const otherAccount = await newAccount(db, other);
    fixture.otherUserLead = await newSession(db, { accountId: otherAccount, userId: other });
    fixture.otherUserChild = await newSession(db, { accountId: otherAccount, userId: other });
    await db.rows(`UPDATE "sessions" SET "retired" = true WHERE "id" = $1`, [
      fixture.otherUserLead,
    ]);
    await db.rows(`UPDATE "sessions" SET "parentSessionId" = $2 WHERE "id" = $1`, [
      fixture.otherUserChild,
      fixture.otherUserLead,
    ]);
  },

  // Bug caught: a sub-agent left live under a retired lead (the 2,151 that pile up), only the first
  // level retired, a live lead's sub-agent or a handed-over session retired, updatedAt (the last
  // activity that orders the list) bumped by the rewrite.
  afterUp: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    expect(
      await Promise.all(
        [
          fixture.retiredLead,
          fixture.child,
          fixture.grandchild,
          fixture.alreadyRetiredChild,
          fixture.handedOver,
          fixture.belowHandedOver,
          fixture.liveLead,
          fixture.liveLeadChild,
          fixture.otherUserLead,
          fixture.otherUserChild,
        ].map(retired),
      ),
    ).toEqual([true, true, true, true, false, false, false, false, true, true]);
    const { updatedAt } = await db.one(stateOf, [fixture.grandchild]);
    expect((updatedAt as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "retireBackfilledSessions"`),
    ).toBeGreaterThanOrEqual(3);
  },

  // Bug caught: a down that un-retires a session the owner retired by hand, or leaves the backfilled
  // sub-agents retired, or the record behind.
  afterDown: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    expect(
      await Promise.all(
        [
          fixture.retiredLead,
          fixture.child,
          fixture.grandchild,
          fixture.alreadyRetiredChild,
          fixture.otherUserLead,
          fixture.otherUserChild,
        ].map(retired),
      ),
    ).toEqual([true, false, false, true, true, false]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'retireBackfilledSessions'`,
      ),
    ).toBe(0);
  },
};

export default step;
