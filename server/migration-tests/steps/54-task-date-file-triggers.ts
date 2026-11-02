import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 54 (date and file-change triggers on parked cards), over a user with a parked card on
 * a text trigger and one on a cardDone trigger. High tier (migration; data integrity). The up
 * redefines the trigger kind check and adds columns; the down refuses while a new-kind trigger
 * exists, which the reverse pass shows below.
 */

const MIGRATION = '54-task-date-file-triggers';
const SHA = 'a'.repeat(40);

const fixture = { user: 0, waited: 0 };

const card = async (q: Queries, columns: Record<string, unknown>): Promise<string | null> => {
  const row = { userId: fixture.user, title: 'Card', status: 'parked', ...columns };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "tasks" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const triggers = async (q: Queries): Promise<Array<string>> =>
  (
    await q.rows(
      `SELECT "triggerKind", "triggerText", "triggerTaskId" FROM "tasks"
        WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.user],
    )
  ).map(
    (row) =>
      `${String(row['triggerKind'])} ${String(row['triggerText'])} ${String(row['triggerTaskId'])}`,
  );

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

let before: Array<string> = [];

const step: Step = {
  declares: {
    constraints: {
      'tasks.tasks_triggerKind_check': "widened to take 'date' and 'fileChange'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.waited = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Waited on')`,
      [fixture.user],
    );
    expect(await card(db, { triggerKind: 'text', triggerText: 'someday' })).toBeNull();
    expect(await card(db, { triggerKind: 'cardDone', triggerTaskId: fixture.waited })).toBeNull();
    before = await triggers(db);
  },

  // Bug caught: the up leaving a date or file trigger refused, letting a date trigger in without
  // its time or a file trigger without its path or sha, a malformed sha, a new column set on a
  // trigger of another kind or on a card with no trigger, or touching an existing card.
  afterUp: async (db) => {
    expect(await triggers(db)).toEqual(before);
    const at = '2026-01-01T00:00:00Z';
    const file = { triggerKind: 'fileChange', triggerPath: 'src', triggerSinceSha: SHA };
    await db.probe(async (q) => {
      expect(await card(q, { triggerKind: 'date', triggerAt: at })).toBeNull();
      expect(await card(q, file)).toBeNull();
      expect(await card(q, { triggerKind: 'date' })).toBe('tasks_trigger_at');
      expect(await card(q, { triggerKind: 'text', triggerText: 't', triggerAt: at })).toBe(
        'tasks_trigger_at',
      );
      expect(await card(q, { triggerAt: at })).toBe('tasks_trigger_at');
      expect(await card(q, { ...file, triggerPath: null })).toBe('tasks_trigger_path');
      expect(await card(q, { triggerPath: 'src' })).toBe('tasks_trigger_path');
      expect(await card(q, { ...file, triggerSinceSha: null })).toBe('tasks_trigger_since');
      expect(await card(q, { ...file, triggerSinceSha: 'A'.repeat(40) })).toBe(
        'tasks_trigger_since',
      );
      expect(await card(q, { ...file, triggerSinceSha: '--output=x' })).toBe('tasks_trigger_since');
      expect(await card(q, { triggerKind: 'time' })).toBe('tasks_triggerKind_check');
    });
    // a date trigger stays, so the reverse pass shows the down refusing it
    expect(await card(db, { triggerKind: 'date', triggerAt: at })).toBeNull();
  },

  // Bug caught: a down that drops a date trigger's card or rewrites it on its own, or that does not
  // refuse with the count while one exists.
  beforeDown: async (db) => {
    const held = await triggers(db);
    expect(await errorOf(db.migrate(MIGRATION, 'down'))).toBe(
      'Migration 54 down: 1 card(s) hold a date or file trigger, which the narrow trigger check cannot take. Clear those triggers first.',
    );
    expect(await triggers(db)).toEqual(held);
    // the owner clears the trigger, as the refusal asks, so the down can run
    await db.rows(
      `UPDATE "tasks" SET "triggerKind" = NULL, "triggerAt" = NULL
        WHERE "userId" = $1 AND "triggerKind" = 'date'`,
      [fixture.user],
    );
  },

  // Bug caught: a down that touches the cards with old-kind triggers, or does not bring the narrow
  // kind check back.
  afterDown: async (db) => {
    expect(await triggers(db)).toEqual([...before, 'null null null']);
    expect(await card(db, { triggerKind: 'date' })).toBe('tasks_triggerKind_check');
  },
};

export default step;
