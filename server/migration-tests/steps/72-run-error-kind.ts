import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 72 (runs."errorKind"), over a user and a session with a failed run from before it. High
 * tier: the column holds data the hub writes from error shapes it does not control. Adds a nullable
 * column and two constraints only, so it declares nothing.
 */

const fixture = { owner: 0, sessionId: '', failedRun: '' };

// A closed run with these columns; the name of the constraint that refuses it, null when it landed.
const closedRun = async (q: Queries, columns: Record<string, unknown>): Promise<string | null> => {
  const row = {
    runId: crypto.randomUUID(),
    sessionId: fixture.sessionId,
    userId: fixture.owner,
    endedAt: new Date(),
    reply: '',
    ...columns,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "runs" ("startedAt", ${names.map((name) => `"${name}"`).join(', ')})
     VALUES (now(), ${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
    fixture.failedRun = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
         "error", "reply")
       VALUES ($1, $2, $3, now(), now(), 'failed', 'The run failed', '')`,
      [fixture.failedRun, fixture.sessionId, fixture.owner],
    );
  },

  // Bug caught: a run failed before the migration gaining a made-up kind; a kind outside the list
  // stored; a kind on a run that did not fail or stall, or on one still open.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "outcome", "error", "errorKind" FROM "runs" WHERE "runId" = $1`, [
        fixture.failedRun,
      ]),
    ).toEqual({ outcome: 'failed', error: 'The run failed', errorKind: null });
    await db.probe(async (q) => {
      expect([
        await closedRun(q, {
          outcome: 'failed',
          error: 'API overloaded (529)',
          errorKind: 'overloaded',
        }),
        await closedRun(q, { outcome: 'failed', error: 'The run failed' }),
        await closedRun(q, { outcome: 'stalled', errorKind: 'stall' }),
        await closedRun(q, { outcome: 'failed', error: 'x', errorKind: 'meltdown' }),
        await closedRun(q, { outcome: 'finished', errorKind: 'unknown' }),
        await closedRun(q, { outcome: 'stopped', errorKind: 'unknown' }),
        await q.refusal(
          `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "errorKind")
           VALUES ($1, $2, $3, now(), 'unknown')`,
          [crypto.randomUUID(), fixture.sessionId, fixture.owner],
        ),
      ]).toEqual([
        null,
        null,
        null,
        'runs_errorKind_check',
        'runs_errorKind_outcome',
        'runs_errorKind_outcome',
        'runs_errorKind_outcome',
      ]);
    });
  },

  // Bug caught: a rollback that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'runs' AND column_name = 'errorKind'`,
      ),
    ).toBe(0);
  },
};

export default step;
