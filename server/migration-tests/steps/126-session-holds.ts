import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 126 (who holds a session: ownerHold, agentHold, pausedByAgentId, holdStopped). High
 * tier (migration; it decides who may release a hold): a session paused before it reads as an owner
 * hold (the old data cannot tell the owner's pause from an agent's, and an agent must not release
 * the owner's) with no agent hold and no agent; a session not paused has no hold; a retired session
 * loses its pause (declared: `paused` and `pausedBy` are rewritten on purpose); the flags are stored and read
 * back; and the down drops the four columns and leaves `paused` and `pausedBy` alone.
 */

const fixture = { user: 0, paused: '', cascaded: '', idle: '', retiredPaused: '', root: '' };

const holdOf = `SELECT "paused", "pausedBy", "ownerHold", "agentHold", "pausedByAgentId", "holdStopped"
                  FROM "sessions" WHERE "id" = $1`;

const step: Step = {
  declares: {
    columns: {
      'sessions.paused': 'a retired session loses its pause, so the bar stops counting it',
      'sessions.pausedBy': "a retired session's cascade marker goes with its pause",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'session-holds');
    const account = await newAccount(db, fixture.user);
    const make = async (): Promise<string> =>
      newSession(db, { accountId: account, userId: fixture.user });
    fixture.paused = await make();
    fixture.cascaded = await make();
    fixture.idle = await make();
    fixture.retiredPaused = await make();
    fixture.root = await make();
    await db.rows(`UPDATE "sessions" SET "paused" = true WHERE "id" = ANY($1)`, [
      [fixture.paused, fixture.cascaded, fixture.retiredPaused],
    ]);
    await db.rows(`UPDATE "sessions" SET "pausedBy" = $2 WHERE "id" = $1`, [
      fixture.cascaded,
      fixture.root,
    ]);
    await db.rows(`UPDATE "sessions" SET "pausedBy" = $2, "retired" = true WHERE "id" = $1`, [
      fixture.retiredPaused,
      fixture.root,
    ]);
  },

  // Bug caught: an existing pause turned into an agent hold (any lead's resume_agent could release a
  // pause the owner set); an existing pause losing its flag or its cascade marker; a retired session still counted as paused; a flag not
  // stored as written.
  afterUp: async (db) => {
    const oldPause = {
      ownerHold: true,
      agentHold: false,
      pausedByAgentId: null,
      holdStopped: false,
    };
    const noHold = {
      ownerHold: false,
      agentHold: false,
      pausedByAgentId: null,
      holdStopped: false,
    };
    expect(await db.one(holdOf, [fixture.paused])).toEqual({
      paused: true,
      pausedBy: null,
      ...oldPause,
    });
    expect(await db.one(holdOf, [fixture.cascaded])).toEqual({
      paused: true,
      pausedBy: fixture.root,
      ...oldPause,
    });
    expect(await db.one(holdOf, [fixture.idle])).toEqual({
      paused: false,
      pausedBy: null,
      ...noHold,
    });
    expect(await db.one(holdOf, [fixture.retiredPaused])).toEqual({
      paused: false,
      pausedBy: null,
      ...noHold,
    });
    await db.probe(async (queries) => {
      await queries.rows(
        `UPDATE "sessions" SET "paused" = true, "ownerHold" = true, "holdStopped" = true WHERE "id" = $1`,
        [fixture.idle],
      );
      expect(await queries.one(holdOf, [fixture.idle])).toEqual({
        paused: true,
        pausedBy: null,
        ownerHold: true,
        agentHold: false,
        pausedByAgentId: null,
        holdStopped: true,
      });
    });
  },

  // Bug caught: the down changing the paused flag or the marker along with the columns.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessions'
            AND "column_name" IN ('ownerHold', 'agentHold', 'pausedByAgentId', 'holdStopped')`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT "paused", "pausedBy" FROM "sessions" WHERE "id" = $1`, [
        fixture.cascaded,
      ]),
    ).toEqual({ paused: true, pausedBy: fixture.root });
  },
};

export default step;
