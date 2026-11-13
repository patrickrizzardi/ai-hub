import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 102 (hubSuggestions), over a user with an agent and a card and a second user with the
 * same. High tier (migration; data integrity): the checks and keys are what keep a suggestion's
 * text within its limits, an archived one carrying its reason, a card link on a filed one only, and
 * one user's suggestion off another's agent or card. A pure add: no row is lost or rewritten, which
 * the chain's judgement of the up shows with no declaration here.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, task: 0, otherTask: 0 };

const insertSuggestion = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    kind: 'tool',
    title: 'A tool',
    body: 'Why',
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "hubSuggestions" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Coder');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.task = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
    fixture.otherTask = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Theirs')`,
      [fixture.other],
    );
  },

  // Bug caught: a kind or status outside its set; an empty or over-long title or body stored; an
  // archived suggestion with no reason (or a blank one); a card link on a suggestion that is not
  // filed; a suggestion naming another user's agent or card; a deleted agent or card taking the
  // suggestion with it, or leaving a dangling id; a deleted user's suggestions left behind.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insertSuggestion(q)).toBeNull();
      expect(await insertSuggestion(q, { kind: 'idea' })).toBe('hubSuggestions_kind_check');
      expect(await insertSuggestion(q, { status: 'done' })).toBe('hubSuggestions_status_check');
      expect(await insertSuggestion(q, { title: '' })).toBe('hubSuggestions_title_check');
      expect(await insertSuggestion(q, { title: 'x'.repeat(121) })).toBe(
        'hubSuggestions_title_check',
      );
      expect(await insertSuggestion(q, { title: 'x'.repeat(120) })).toBeNull();
      expect(await insertSuggestion(q, { body: '' })).toBe('hubSuggestions_body_check');
      expect(await insertSuggestion(q, { body: 'x'.repeat(4001) })).toBe(
        'hubSuggestions_body_check',
      );
      expect(await insertSuggestion(q, { status: 'archived' })).toBe(
        'hubSuggestions_archived_reason',
      );
      expect(await insertSuggestion(q, { status: 'archived', statusReason: '' })).toBe(
        'hubSuggestions_archived_reason',
      );
      expect(
        await insertSuggestion(q, { status: 'archived', statusReason: 'Done elsewhere' }),
      ).toBeNull();
      expect(await insertSuggestion(q, { taskId: fixture.task })).toBe('hubSuggestions_task_filed');
      expect(await insertSuggestion(q, { status: 'filed', taskId: fixture.task })).toBeNull();
      expect(await insertSuggestion(q, { agentId: fixture.otherAgent })).toBe(
        'hubSuggestions_agent_fkey',
      );
      expect(await insertSuggestion(q, { status: 'filed', taskId: fixture.otherTask })).toBe(
        'hubSuggestions_task_fkey',
      );

      // a deleted agent or card leaves the suggestion, with the id cleared
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [fixture.task]);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "hubSuggestions"
            WHERE "userId" = $1 AND "agentId" IS NULL AND "taskId" IS NULL`,
          [fixture.user],
        ),
      ).toBeGreaterThan(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "hubSuggestions"
            WHERE "agentId" = $1 OR "taskId" = $2`,
          [fixture.agent, fixture.task],
        ),
      ).toBe(0);

      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.user]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "hubSuggestions" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'hubSuggestions'`,
      ),
    ).toBe(0);
  },
};

export default step;
