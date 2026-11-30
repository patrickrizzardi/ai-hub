import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 138 (a plan's status follows its cards: boardPlans.statusByHand and the backfill record
 * boardPlanStatusBackfills), over plans in every state its rules tell apart. High tier (migration;
 * the backfill rewrites existing data). The up rewrites boardPlans.status, version and updatedAt of
 * the plans it moves, which it declares; nothing else is lost or rewritten.
 *
 * The seed writes one plan per rule, each with its own user so the chain's other seeds cannot join
 * it: the expected result of the up, and of the down, is in `plans`.
 */

const fixture = { user: 0, project: 0, plans: new Map<string, number>() };

interface Case {
  status: string;
  cards: Array<string>;
  approval?: string;
  // the plan's status after the up; the same as `status` when the plan is left alone
  afterUp: string;
  statusByHand: boolean;
}

const CASES: Record<string, Case> = {
  'queued, one done and one cancelled': {
    status: 'queued',
    cards: ['done', 'cancelled'],
    afterUp: 'done',
    statusByHand: false,
  },
  'queued, every card cancelled': {
    status: 'queued',
    cards: ['cancelled', 'cancelled'],
    afterUp: 'cancelled',
    statusByHand: false,
  },
  'backlog, one card in progress': {
    status: 'backlog',
    cards: ['inProgress', 'queued'],
    afterUp: 'inProgress',
    statusByHand: false,
  },
  'queued, one card in review and one cancelled': {
    status: 'queued',
    cards: ['inReview', 'cancelled'],
    afterUp: 'inProgress',
    statusByHand: false,
  },
  'inProgress, every card done': {
    status: 'inProgress',
    cards: ['done', 'done'],
    afterUp: 'done',
    statusByHand: false,
  },
  'queued, no card': { status: 'queued', cards: [], afterUp: 'queued', statusByHand: false },
  'queued, cards not started': {
    status: 'queued',
    cards: ['queued', 'backlog'],
    afterUp: 'queued',
    statusByHand: false,
  },
  'queued, one cancelled and one open': {
    status: 'queued',
    cards: ['cancelled', 'queued'],
    afterUp: 'queued',
    statusByHand: false,
  },
  'inProgress, cards open': {
    status: 'inProgress',
    cards: ['done', 'queued'],
    afterUp: 'inProgress',
    statusByHand: false,
  },
  'awaiting the owner, a done card': {
    status: 'queued',
    cards: ['done'],
    approval: 'pending',
    afterUp: 'queued',
    statusByHand: false,
  },
  'rejected by the owner, cancelled cards': {
    status: 'queued',
    cards: ['cancelled'],
    approval: 'rejected',
    afterUp: 'queued',
    statusByHand: false,
  },
  'approved, a card done': {
    status: 'queued',
    cards: ['done'],
    approval: 'approved',
    afterUp: 'done',
    statusByHand: false,
  },
  'done by hand, an open card': {
    status: 'done',
    cards: ['queued'],
    afterUp: 'done',
    statusByHand: true,
  },
  'cancelled, a done card': {
    status: 'cancelled',
    cards: ['done'],
    afterUp: 'cancelled',
    statusByHand: true,
  },
};

const idOf = (name: string): number => {
  const id = fixture.plans.get(name);
  if (id === undefined) throw new Error(`no seeded plan "${name}"`);
  return id;
};

const planOf = async (
  q: Queries,
  name: string,
): Promise<{ status: unknown; version: unknown; statusByHand?: unknown }> => {
  const id = idOf(name);
  const hasColumn =
    (await q.count(
      `SELECT count(*)::int AS "n" FROM information_schema.columns
        WHERE table_name = 'boardPlans' AND column_name = 'statusByHand'`,
    )) === 1;
  return q.one(
    `SELECT "status", "version"${hasColumn ? ', "statusByHand"' : ''} FROM "boardPlans" WHERE "id" = $1`,
    [id],
  );
};

// the moved plan whose status the test changes before the down, which the down must leave
const MOVED_AFTER_UP = 'queued, one done and one cancelled';

const MOVED = Object.entries(CASES).filter(([, one]) => one.afterUp !== one.status);

const step: Step = {
  declares: {
    columns: {
      'boardPlans.status': 'a plan whose cards say it started or finished takes that status',
      'boardPlans.version':
        'a plan the backfill moved gets a new version, so an open edit is stale',
      'boardPlans.updatedAt': 'a plan the backfill moved is updated now',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await newProject(db, fixture.user);
    for (const [name, one] of Object.entries(CASES)) {
      const plan = await db.id(
        `INSERT INTO "boardPlans" ("userId", "projectId", "title", "status", "approval")
         VALUES ($1, $2, $3, $4, $5)`,
        [fixture.user, fixture.project, name, one.status, one.approval ?? null],
      );
      fixture.plans.set(name, plan);
      for (const status of one.cards) {
        await db.rows(
          `INSERT INTO "tasks" ("userId", "title", "status", "planId") VALUES ($1, 'Card', $2, $3)`,
          [fixture.user, status, plan],
        );
      }
    }
  },

  // Bug caught: a plan the rules move left as it was, a plan they do not move rewritten (an open
  // plan finished, a plan the owner has not approved or rejected moved, a plan done by hand
  // revived), a moved plan keeping its version, or a plan that is done or cancelled not marked as
  // set by hand, so a later card revives it.
  afterUp: async (db) => {
    for (const [name, one] of Object.entries(CASES)) {
      const row = await planOf(db, name);
      expect({ name, status: row.status }).toEqual({ name, status: one.afterUp });
      expect({ name, byHand: row.statusByHand }).toEqual({ name, byHand: one.statusByHand });
      expect({ name, version: row.version }).toEqual({
        name,
        version: one.afterUp === one.status ? 1 : 2,
      });
    }
    expect(
      await db.rows(
        `SELECT p."title", b."oldStatus", b."newStatus"
           FROM "boardPlanStatusBackfills" b JOIN "boardPlans" p ON p."id" = b."planId"
          WHERE p."userId" = $1 ORDER BY b."planId"`,
        [fixture.user],
      ),
    ).toEqual(
      MOVED.map(([title, one]) => ({
        title,
        oldStatus: one.status,
        newStatus: one.afterUp,
      })),
    );
  },

  // Bug caught: a down that clobbers a status someone chose after the up. One moved plan is changed
  // by hand here, and the down must leave it. The plan awaiting the owner is approved first: 94's
  // down refuses while any plan awaits, and its step counts exactly its own.
  beforeDown: async (db) => {
    await db.rows(`UPDATE "boardPlans" SET "approval" = 'approved' WHERE "id" = $1`, [
      idOf('awaiting the owner, a done card'),
    ]);
    await db.rows(`UPDATE "boardPlans" SET "status" = 'inProgress' WHERE "id" = $1`, [
      idOf(MOVED_AFTER_UP),
    ]);
  },

  // Bug caught: a down that leaves a plan with the status the backfill gave it, restores one too
  // many, or leaves the column or the record behind.
  afterDown: async (db) => {
    for (const [name, one] of Object.entries(CASES)) {
      const row = await planOf(db, name);
      const expected = name === MOVED_AFTER_UP ? 'inProgress' : one.status;
      expect({ name, status: row.status }).toEqual({ name, status: expected });
    }
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'boardPlans' AND column_name = 'statusByHand'`,
      ),
    ).toBe(0);
    expect(
      await db.one(`SELECT to_regclass('"boardPlanStatusBackfills"') IS NULL AS "gone"`),
    ).toEqual({
      gone: true,
    });
  },
};

export default step;
