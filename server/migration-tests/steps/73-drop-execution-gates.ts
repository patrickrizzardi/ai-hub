import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 73 (drops the acceptance checks, the backbrief at accept, the 'accept' session mode and
 * a plan's budget), over a card that is high-risk with a backbrief, acceptance checks and check runs
 * on it, a session held in 'accept' and a plan with a budget. Everything it drops is lost on purpose
 * and declared; the card, the session and the plan themselves must survive.
 *
 * rowLoss names the exact number of rows each dropped table holds when the up runs. The seed writes
 * exactly that many, so the chain test matches it; on a real database the rehearsal compares it with
 * what that database holds, and fails until the counts below are what it reports.
 */

const LOST = { taskChecks: 2, checkRuns: 1 } as const;

const fixture = { user: 0, card: 0, session: '', plan: 0 };

const columnsOf = async (q: Queries, table: string, columns: Array<string>): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = $1 AND column_name = ANY($2)`,
    [table, columns],
  );

const exists = async (db: Db, table: string): Promise<boolean> =>
  (await db.one(`SELECT to_regclass('"${table}"') IS NOT NULL AS "exists"`))['exists'] === true;

const setMode = async (q: Queries, mode: string): Promise<string | null> =>
  q.refusal(`UPDATE "sessions" SET "mode" = $1 WHERE "id" = $2`, [mode, fixture.session]);

const modeOf = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT "mode" FROM "sessions" WHERE "id" = $1`, [fixture.session]))['mode'];

const TASK_COLUMNS = ['highRisk', 'highRiskReason', 'backbrief'];
const BUDGET_COLUMNS = ['budgetMinutes', 'budgetCostUsd'];

const step: Step = {
  rowLoss: {
    taskChecks: {
      rows: LOST.taskChecks,
      reason: 'acceptance checks are text on the card now; nothing stores or runs them',
    },
    checkRuns: { rows: LOST.checkRuns, reason: 'the hub no longer runs acceptance checks' },
  },
  declares: {
    tables: {
      taskChecks: 'acceptance checks are text on the card now; nothing stores or runs them',
      checkRuns: 'the hub no longer runs acceptance checks',
    },
    columns: {
      'tasks.highRisk': 'risk is approved once, at planning time, not per card',
      'tasks.highRiskReason': 'goes with tasks.highRisk',
      'tasks.backbrief': 'a worker accepts a card with no backbrief',
      'sessions.awaitsAccept': 'no session waits on its leader to accept a card',
      'sessions.mode': "a session held in 'accept' becomes 'work'",
      'boardPlans.budgetMinutes': 'the plan record no longer carries a budget',
      'boardPlans.budgetCostUsd': 'the plan record no longer carries a budget',
    },
    constraints: {
      'tasks.tasks_highRisk_reason': 'goes with the high-risk columns it checked',
      'tasks.tasks_backbrief_object': 'goes with tasks.backbrief',
      'sessions.sessions_mode_check': "back to work, consult and brief: 'accept' is gone",
      'boardPlans.boardPlans_budget_check': 'goes with the budget columns it checked',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    await db.rows(
      `UPDATE "sessions" SET "mode" = 'accept', "awaitsAccept" = true WHERE "id" = $1`,
      [fixture.session],
    );
    fixture.card = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "highRisk", "highRiskReason", "backbrief")
       VALUES ($1, 'Card', true, 'R5 item 1', '{"confirmation": "x", "state": "waiting"}')`,
      [fixture.user],
    );
    for (let check = 0; check < LOST.taskChecks; check += 1) {
      await db.rows(
        `INSERT INTO "taskChecks" ("userId", "taskId", "kind", "run", "setByKind")
         VALUES ($1, $2, 'command', 'true', 'hub')`,
        [fixture.user, fixture.card],
      );
    }
    for (let checkRun = 0; checkRun < LOST.checkRuns; checkRun += 1) {
      await db.rows(
        `INSERT INTO "checkRuns" ("userId", "taskId", "sessionId", "status", "finishedAt")
         VALUES ($1, $2, $3, 'pass', now())`,
        [fixture.user, fixture.card, fixture.session],
      );
    }
    fixture.plan = await db.id(
      `INSERT INTO "boardPlans" ("userId", "title", "body", "budgetMinutes", "budgetCostUsd")
       VALUES ($1, 'Planned', 'by hand', 90, 12.5)`,
      [fixture.user],
    );
  },

  // Bug caught: a table, column or check left behind; the accept session deleted, or the mode check
  // narrowed before it was moved (the up fails), or 'accept' still admitted; the card, the session
  // or the plan lost or rewritten with what was dropped from them.
  afterUp: async (db) => {
    expect([await exists(db, 'taskChecks'), await exists(db, 'checkRuns')]).toEqual([false, false]);
    expect([
      await columnsOf(db, 'tasks', TASK_COLUMNS),
      await columnsOf(db, 'sessions', ['awaitsAccept']),
      await columnsOf(db, 'boardPlans', BUDGET_COLUMNS),
    ]).toEqual([0, 0, 0]);
    expect(await modeOf(db)).toBe('work');
    await db.probe(async (q) => {
      expect([await setMode(q, 'accept'), await setMode(q, 'brief')]).toEqual([
        'sessions_mode_check',
        null,
      ]);
    });
    expect(await db.one(`SELECT "title" FROM "tasks" WHERE "id" = $1`, [fixture.card])).toEqual({
      title: 'Card',
    });
    expect(
      await db.one(`SELECT "title", "body" FROM "boardPlans" WHERE "id" = $1`, [fixture.plan]),
    ).toEqual({ title: 'Planned', body: 'by hand' });
  },

  // Bug caught: a rollback that leaves a table, column or check out, brings a column back with a
  // default that makes an old card read as high-risk or an old session as held for an accept, or
  // fails on the rows the up left (a NOT NULL column added with no default).
  afterDown: async (db) => {
    expect([await exists(db, 'taskChecks'), await exists(db, 'checkRuns')]).toEqual([true, true]);
    expect([
      await db.count(`SELECT count(*)::int AS "n" FROM "taskChecks"`),
      await db.count(`SELECT count(*)::int AS "n" FROM "checkRuns"`),
    ]).toEqual([0, 0]);
    expect(
      await db.one(
        `SELECT "highRisk", "highRiskReason", "backbrief" FROM "tasks" WHERE "id" = $1`,
        [fixture.card],
      ),
    ).toEqual({ highRisk: false, highRiskReason: null, backbrief: null });
    expect(
      await db.one(`SELECT "mode", "awaitsAccept" FROM "sessions" WHERE "id" = $1`, [
        fixture.session,
      ]),
    ).toEqual({ mode: 'work', awaitsAccept: false });
    expect(
      await db.one(`SELECT "budgetMinutes", "budgetCostUsd" FROM "boardPlans" WHERE "id" = $1`, [
        fixture.plan,
      ]),
    ).toEqual({ budgetMinutes: null, budgetCostUsd: null });
    await db.probe(async (q) => {
      expect([
        await q.refusal(`UPDATE "tasks" SET "highRiskReason" = 'why' WHERE "id" = $1`, [
          fixture.card,
        ]),
        await q.refusal(`UPDATE "tasks" SET "backbrief" = '[]'::jsonb WHERE "id" = $1`, [
          fixture.card,
        ]),
        await q.refusal(`UPDATE "boardPlans" SET "budgetMinutes" = -1 WHERE "id" = $1`, [
          fixture.plan,
        ]),
        await q.refusal(
          `INSERT INTO "taskChecks" ("userId", "taskId", "kind", "setByKind")
           VALUES ($1, $2, 'command', 'owner')`,
          [fixture.user, fixture.card],
        ),
        await setMode(q, 'accept'),
      ]).toEqual([
        'tasks_highRisk_reason',
        'tasks_backbrief_object',
        'boardPlans_budget_check',
        'taskChecks_kind_fields',
        null,
      ]);
    });
  },
};

export default step;
