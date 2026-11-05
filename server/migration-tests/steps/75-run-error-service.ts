import { expect, onTestFinished, spyOn } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 75 (runs."errorKind" takes `service`), over a session with a failed run of every older
 * kind's shape. High tier: the column holds what the hub writes for a failure. Widens one check, so
 * it declares that check; the down rewrites the new kind to `unknown`, which no seeded row has.
 */

const fixture = { owner: 0, sessionId: '', serviceRun: '' };

// what the down prints, caught from beforeDown to afterDown
let warned: Array<string> | null = null;

/*
 * Catches console.warn from here to the end of the chain's test that runs this migration's
 * beforeDown, down and afterDown (one test), and restores it when that test ends however it ends:
 * the down runs between two hooks, so no finally in a hook can enclose it, and a down that throws
 * would otherwise leave every later warning swallowed.
 */
const catchWarnings = (): void => {
  const lines: Array<string> = [];
  const spy = spyOn(console, 'warn').mockImplementation((...args: Array<unknown>) => {
    lines.push(String(args[0]));
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  warned = lines;
};

const failedRun = async (q: Queries, runId: string, errorKind: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
       "error", "errorKind", "reply")
     VALUES ($1, $2, $3, now(), now(), 'failed', 'Postgres 17 did not start', $4, '')`,
    [runId, fixture.sessionId, fixture.owner, errorKind],
  );

const step: Step = {
  declares: {
    constraints: {
      'runs.runs_errorKind_check': "widened to take 'service'",
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
  },

  // Bug caught: the up leaving `service` refused (every run a service failed would then fail to
  // close), or dropping the list so any made-up kind lands.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect([
        await failedRun(q, crypto.randomUUID(), 'service'),
        await failedRun(q, crypto.randomUUID(), 'unknown'),
        await failedRun(q, crypto.randomUUID(), 'meltdown'),
      ]).toEqual([null, null, 'runs_errorKind_check']);
    });
  },

  beforeDown: async (db) => {
    fixture.serviceRun = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
         "error", "errorKind", "reply")
       VALUES ($1, $2, $3, now(), now(), 'failed', 'Postgres 17 did not start', 'service', '')`,
      [fixture.serviceRun, fixture.sessionId, fixture.owner],
    );
    catchWarnings();
  },

  // Bug caught: a down that refuses to run over a `service` run, or one that loses the run or its
  // reason instead of keeping it as `unknown`; the old list not back in force; a rewrite that does
  // not say how many runs it changed.
  afterDown: async (db) => {
    const printed = warned ?? [];
    warned = null;
    expect(printed).toEqual([
      "Migration 75 down: if this rollback commits, 1 run of kind 'service' reads 'unknown', each keeping its error text.",
    ]);
    expect(
      await db.one(`SELECT "outcome", "error", "errorKind" FROM "runs" WHERE "runId" = $1`, [
        fixture.serviceRun,
      ]),
    ).toEqual({ outcome: 'failed', error: 'Postgres 17 did not start', errorKind: 'unknown' });
    await db.probe(async (q) => {
      expect(await failedRun(q, crypto.randomUUID(), 'service')).toBe('runs_errorKind_check');
    });
  },
};

export default step;
