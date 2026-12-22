import { expect, onTestFinished, spyOn } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { owner: 0, sessionId: '', conversationRun: '' };

let warned: Array<string> | null = null;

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
     VALUES ($1, $2, $3, now(), now(), 'failed', 'No conversation found with session ID', $4, '')`,
    [runId, fixture.sessionId, fixture.owner, errorKind],
  );

const step: Step = {
  declares: {
    constraints: {
      'runs.runs_errorKind_check': "widened to take 'conversation_missing'",
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
  },

  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect([
        await failedRun(q, crypto.randomUUID(), 'conversation_missing'),
        await failedRun(q, crypto.randomUUID(), 'unknown'),
        await failedRun(q, crypto.randomUUID(), 'meltdown'),
      ]).toEqual([null, null, 'runs_errorKind_check']);
    });
  },

  beforeDown: async (db) => {
    fixture.conversationRun = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "runs" ("runId", "sessionId", "userId", "startedAt", "endedAt", "outcome",
         "error", "errorKind", "reply")
       VALUES ($1, $2, $3, now(), now(), 'failed', 'No conversation found with session ID', 'conversation_missing', '')`,
      [fixture.conversationRun, fixture.sessionId, fixture.owner],
    );
    catchWarnings();
  },

  afterDown: async (db) => {
    const printed = warned ?? [];
    warned = null;
    expect(printed).toEqual([
      "Migration 2026_12_22_170000_run_error_conversation_missing down: if this rollback commits, 1 run of kind 'conversation_missing' reads 'unknown', each keeping its error text.",
    ]);
    expect(
      await db.one(`SELECT "outcome", "error", "errorKind" FROM "runs" WHERE "runId" = $1`, [
        fixture.conversationRun,
      ]),
    ).toEqual({
      outcome: 'failed',
      error: 'No conversation found with session ID',
      errorKind: 'unknown',
    });
    await db.probe(async (q) => {
      expect(await failedRun(q, crypto.randomUUID(), 'conversation_missing')).toBe(
        'runs_errorKind_check',
      );
    });
  },
};

export default step;
