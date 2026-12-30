import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

const fixture = { user: 0, ownerCard: 0, leadCard: 0, openCard: 0, ownerEvent: 0, leadEvent: 0 };

const blockedByOf = async (db: Queries, table: string, id: number): Promise<unknown> =>
  (await db.one(`SELECT "blockedBy" FROM "${table}" WHERE "id" = $1`, [id]))['blockedBy'];

const newBlockedCard = async (db: Queries, blockedBy: string): Promise<number> =>
  db.id(
    `INSERT INTO "tasks" ("userId", "title", "status", "blockedBy", "blockedReason")
     VALUES ($1, $2, 'blocked', $3, 'waiting')`,
    [fixture.user, `Blocked on ${blockedBy}`, blockedBy],
  );

const newBlockEvent = async (db: Queries, card: number, blockedBy: string): Promise<number> =>
  db.id(
    `INSERT INTO "taskEvents" ("taskId", "userId", "fromStatus", "toStatus", "actorKind", "note", "blockedBy")
     VALUES ($1, $2, 'inProgress', 'blocked', 'agent', 'waiting', $3)`,
    [card, fixture.user, blockedBy],
  );

const step: Step = {
  declares: {
    columns: {
      'tasks.blockedBy': "values rewritten: 'patrick' becomes 'owner'; 'lead' and null stay",
      'taskEvents.blockedBy': "values rewritten: 'patrick' becomes 'owner'; 'lead' and null stay",
    },
    constraints: {
      'tasks.tasks_blockedBy_check': "redefined: the owner's value is 'owner', not 'patrick'",
      'taskEvents.taskEvents_blockedBy_check':
        "redefined: the owner's value is 'owner', not 'patrick'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'blocked-by-owner');
    fixture.ownerCard = await newBlockedCard(db, 'patrick');
    fixture.leadCard = await newBlockedCard(db, 'lead');
    fixture.openCard = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "status") VALUES ($1, 'Open card', 'backlog')`,
      [fixture.user],
    );
    fixture.ownerEvent = await newBlockEvent(db, fixture.ownerCard, 'patrick');
    fixture.leadEvent = await newBlockEvent(db, fixture.leadCard, 'lead');
  },

  afterUp: async (db) => {
    expect(await blockedByOf(db, 'tasks', fixture.ownerCard)).toBe('owner');
    expect(await blockedByOf(db, 'tasks', fixture.leadCard)).toBe('lead');
    expect(await blockedByOf(db, 'tasks', fixture.openCard)).toBeNull();
    expect(await blockedByOf(db, 'taskEvents', fixture.ownerEvent)).toBe('owner');
    expect(await blockedByOf(db, 'taskEvents', fixture.leadEvent)).toBe('lead');
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "tasks" WHERE "blockedBy" = 'patrick'`),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "taskEvents" WHERE "blockedBy" = 'patrick'`),
    ).toBe(0);
    await db.probe(async (queries) => {
      expect(
        await queries.refusal(`UPDATE "tasks" SET "blockedBy" = 'patrick' WHERE "id" = $1`, [
          fixture.ownerCard,
        ]),
      ).toBe('tasks_blockedBy_check');
      expect(
        await queries.refusal(`UPDATE "taskEvents" SET "blockedBy" = 'patrick' WHERE "id" = $1`, [
          fixture.ownerEvent,
        ]),
      ).toBe('taskEvents_blockedBy_check');
      expect(
        await queries.refusal(`UPDATE "tasks" SET "blockedBy" = 'owner' WHERE "id" = $1`, [
          fixture.leadCard,
        ]),
      ).toBeNull();
    });
  },

  afterDown: async (db) => {
    expect(await blockedByOf(db, 'tasks', fixture.ownerCard)).toBe('patrick');
    expect(await blockedByOf(db, 'tasks', fixture.leadCard)).toBe('lead');
    expect(await blockedByOf(db, 'taskEvents', fixture.ownerEvent)).toBe('patrick');
    expect(await blockedByOf(db, 'taskEvents', fixture.leadEvent)).toBe('lead');
    await db.probe(async (queries) => {
      expect(
        await queries.refusal(`UPDATE "tasks" SET "blockedBy" = 'owner' WHERE "id" = $1`, [
          fixture.ownerCard,
        ]),
      ).toBe('tasks_blockedBy_check');
    });
  },
};

export default step;
