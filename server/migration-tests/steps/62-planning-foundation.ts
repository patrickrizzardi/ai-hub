import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 62 (the plan record's fields, lessons and lessonPlans), over two users who each have a
 * plan written before it, an agent, a session and a card. High tier for the keys that keep one
 * user's lesson or plan link off another user's plan, card, session or agent, and for the checks
 * that keep a lesson's status, reason and reviewer together. Adds tables, columns, constraints and
 * indexes only, so it declares nothing.
 */

interface World {
  user: number;
  agent: number;
  session: string;
  task: number;
  plan: number;
}

const blank: World = { user: 0, agent: 0, session: '', task: 0, plan: 0 };
const fixture: { owner: World; stranger: World } = { owner: { ...blank }, stranger: { ...blank } };

const newWorld = async (q: Queries, name: string): Promise<World> => {
  const user = await newUser(q, name);
  const accountId = await newAccount(q, user);
  const agent = await newAgent(q, user, 'Writer');
  const session = await newSession(q, { accountId, userId: user });
  const task = await q.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [user]);
  const plan = await q.id(
    `INSERT INTO "boardPlans" ("userId", "projectId", "title", "body")
     VALUES ($1, $2, 'Old plan', 'by hand')`,
    [user, await newProject(q, user)],
  );
  return { user, agent, session, task, plan };
};

const insertSql = (table: string, row: Record<string, unknown>): string => {
  const names = Object.keys(row);
  return `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`;
};

const insert = async (
  q: Queries,
  table: string,
  row: Record<string, unknown>,
): Promise<string | null> => q.refusal(insertSql(table, row), Object.values(row));

const insertId = async (q: Queries, table: string, row: Record<string, unknown>): Promise<number> =>
  q.id(insertSql(table, row), Object.values(row));

const lesson = (columns: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: fixture.owner.user,
  class: 'Parallel agents with no shared schema diverge',
  cause: 'No schema step before the split',
  appliesWhen: 'Two or more agents write one contract',
  changeTargetKind: 'planQuestion',
  changeTarget: 'Operational: schema before split',
  endState: 'The question exists and is asked',
  ...columns,
});

const planUpdate = async (
  q: Queries,
  set: string,
  bind: Array<unknown> = [],
): Promise<string | null> =>
  q.refusal(`UPDATE "boardPlans" SET ${set} WHERE "id" = $1`, [fixture.owner.plan, ...bind]);

const exists = async (q: Queries, table: string): Promise<boolean> =>
  (await q.one(`SELECT to_regclass('"${table}"') IS NOT NULL AS "exists"`))['exists'] === true;

const NEW_COLUMNS = [
  'level',
  'style',
  'rigor',
  'parentPlanId',
  'supersedesPlanId',
  'paragraphs',
  'intentSource',
  'intentMessageId',
  'styleFields',
  'measures',
  'budgetMinutes',
  'budgetCostUsd',
];

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
  },

  // Bug caught: a plan from before the migration reading with no rigor or a null measures list (a
  // NOT NULL column with no default, which the create path that names neither would also trip);
  // a plan naming another user's plan as its parent or the plan it supersedes; a lesson naming
  // another user's card, session or agent, or linked to another user's plan; a second `from` plan
  // on one lesson; an archived lesson with no reason; a pending lesson carrying a reviewer or an
  // approved one without; a value outside its list let in.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT "rigor", "measures", "level", "paragraphs", "body" FROM "boardPlans" WHERE "id" = $1`,
        [fixture.owner.plan],
      ),
    ).toEqual([
      { rigor: 'standard', measures: [], level: null, paragraphs: null, body: 'by hand' },
    ]);
    await db.probe(async (q) => {
      const { owner, stranger } = fixture;
      const child = await insertId(q, 'boardPlans', {
        userId: owner.user,
        title: 'Child',
        parentPlanId: owner.plan,
        supersedesPlanId: owner.plan,
        level: 'operational',
        style: 'rapid',
        rigor: 'precision',
        paragraphs: JSON.stringify({ situation: 's' }),
        measures: JSON.stringify([{ kind: 'effectiveness', text: 'm' }]),
        budgetMinutes: 30,
        budgetCostUsd: '1.25',
      });
      const message = await q.id(
        `INSERT INTO "sessionMessages" ("sessionId", "type", "payload", "createdAt")
         VALUES ($1, 'user', '{}', now())`,
        [owner.session],
      );
      const mine = await insertId(q, 'lessons', lesson());
      expect([
        await planUpdate(q, `"intentSource" = 'quoted', "intentMessageId" = $2`, [message]),
        await insert(q, 'lessonPlans', {
          lessonId: mine,
          planId: child,
          userId: owner.user,
          kind: 'from',
        }),
        await insert(q, 'lessonPlans', {
          lessonId: mine,
          planId: owner.plan,
          userId: owner.user,
          kind: 'applied',
        }),
        await insert(
          q,
          'lessons',
          lesson({
            instanceTaskId: owner.task,
            instanceSessionId: owner.session,
            writtenByAgentId: owner.agent,
            status: 'approved',
            reviewedByKind: 'agent',
            reviewedByAgentId: owner.agent,
          }),
        ),
        await insert(q, 'lessons', lesson({ status: 'parked', statusReason: 'fourth' })),
      ]).toEqual([null, null, null, null, null]);
      const refused = [
        await planUpdate(q, `"parentPlanId" = $2`, [stranger.plan]),
        await planUpdate(q, `"supersedesPlanId" = $2`, [stranger.plan]),
        await planUpdate(q, `"parentPlanId" = "id"`),
        await planUpdate(q, `"supersedesPlanId" = "id"`),
        await planUpdate(q, `"level" = 'grand'`),
        await planUpdate(q, `"rigor" = 'loose'`),
        await planUpdate(q, `"intentSource" = 'guessed'`),
        await planUpdate(q, `"budgetMinutes" = -1`),
        await planUpdate(q, `"budgetCostUsd" = -0.01`),
        await planUpdate(q, `"measures" = '{}'`),
        await planUpdate(q, `"paragraphs" = '[]'`),
        await planUpdate(q, `"styleFields" = '"x"'`),
        await planUpdate(q, `"intentMessageId" = $2`, [message + 1000]),
        await insert(q, 'lessons', lesson({ instanceTaskId: stranger.task })),
        await insert(q, 'lessons', lesson({ instanceSessionId: stranger.session })),
        await insert(q, 'lessons', lesson({ writtenByAgentId: stranger.agent })),
        await insert(
          q,
          'lessons',
          lesson({
            status: 'approved',
            reviewedByKind: 'agent',
            reviewedByAgentId: stranger.agent,
          }),
        ),
        await insert(q, 'lessons', lesson({ changeTargetKind: 'vibe' })),
        await insert(q, 'lessons', lesson({ status: 'forgotten', reviewedByKind: 'owner' })),
        await insert(q, 'lessons', lesson({ status: 'archived', reviewedByKind: 'owner' })),
        await insert(
          q,
          'lessons',
          lesson({ status: 'approved', reviewedByKind: 'owner', reviewedByAgentId: owner.agent }),
        ),
        await insert(q, 'lessons', lesson({ reviewedByKind: 'owner' })),
        await insert(q, 'lessons', lesson({ status: 'approved' })),
        await insert(q, 'lessons', lesson({ status: 'approved', reviewedByKind: 'robot' })),
        await insert(q, 'lessonPlans', {
          lessonId: mine,
          planId: stranger.plan,
          userId: owner.user,
          kind: 'applied',
        }),
        await insert(q, 'lessonPlans', {
          lessonId: mine,
          planId: owner.plan,
          userId: owner.user,
          kind: 'from',
        }),
        await insert(q, 'lessonPlans', {
          lessonId: mine,
          planId: owner.plan,
          userId: owner.user,
          kind: 'seen',
        }),
      ];
      expect(refused).toEqual([
        'boardPlans_parent_fkey',
        'boardPlans_supersedes_fkey',
        'boardPlans_parent_differs',
        'boardPlans_supersedes_differs',
        'boardPlans_level_check',
        'boardPlans_rigor_check',
        'boardPlans_intentSource_check',
        'boardPlans_budget_check',
        'boardPlans_budget_check',
        'boardPlans_measures_array',
        'boardPlans_paragraphs_object',
        'boardPlans_styleFields_object',
        'boardPlans_intentMessage_fkey',
        'lessons_task_fkey',
        'lessons_session_fkey',
        'lessons_writer_fkey',
        'lessons_reviewer_fkey',
        'lessons_changeTargetKind_check',
        'lessons_status_check',
        'lessons_archived_reason',
        'lessons_reviewer_agent',
        'lessons_reviewed',
        'lessons_reviewed',
        'lessons_reviewedByKind_check',
        'lessonPlans_plan_fkey',
        'lessonPlans_one_from',
        'lessonPlans_kind_check',
      ]);
    });
  },

  // Bug caught: deleting the card, session, agent or transcript entry a lesson or plan names
  // deleting the lesson or plan (instead of nulling its own column); deleting a parent plan
  // deleting its child; a plan a lesson came from being deletable, so the lesson loses where it
  // came from; deleting the user leaving lessons or links behind.
  atLatest: async (db) => {
    await db.probe(async (q) => {
      const { owner } = fixture;
      const projectId = await newProject(q, owner.user);
      const parent = await insertId(q, 'boardPlans', {
        userId: owner.user,
        projectId,
        title: 'Parent',
      });
      const child = await insertId(q, 'boardPlans', {
        userId: owner.user,
        projectId,
        title: 'Child',
        parentPlanId: parent,
        supersedesPlanId: parent,
      });
      const message = await q.id(
        `INSERT INTO "sessionMessages" ("sessionId", "type", "payload", "createdAt")
         VALUES ($1, 'user', '{}', now())`,
        [owner.session],
      );
      await q.rows(
        `UPDATE "boardPlans" SET "intentSource" = 'quoted', "intentMessageId" = $2 WHERE "id" = $1`,
        [child, message],
      );
      const written = await insertId(
        q,
        'lessons',
        lesson({
          instanceTaskId: owner.task,
          instanceSessionId: owner.session,
          writtenByAgentId: owner.agent,
          status: 'approved',
          reviewedByKind: 'agent',
          reviewedByAgentId: owner.agent,
        }),
      );
      await insert(q, 'lessonPlans', {
        lessonId: written,
        planId: owner.plan,
        userId: owner.user,
        kind: 'from',
      });
      expect(await q.refusal(`DELETE FROM "boardPlans" WHERE "id" = $1`, [owner.plan])).toBe(
        'lessonPlans_plan_fkey',
      );
      await q.rows(`DELETE FROM "boardPlans" WHERE "id" = $1`, [parent]);
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [owner.task]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [owner.agent]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [owner.session]);
      expect(
        await q.rows(
          `SELECT "parentPlanId", "supersedesPlanId", "intentSource", "intentMessageId"
           FROM "boardPlans" WHERE "id" = $1`,
          [child],
        ),
      ).toEqual([
        {
          parentPlanId: null,
          supersedesPlanId: null,
          intentSource: 'quoted',
          intentMessageId: null,
        },
      ]);
      expect(
        await q.rows(
          `SELECT "instanceTaskId", "instanceSessionId", "writtenByAgentId", "reviewedByAgentId",
                  "status"
           FROM "lessons" WHERE "id" = $1`,
          [written],
        ),
      ).toEqual([
        {
          instanceTaskId: null,
          instanceSessionId: null,
          writtenByAgentId: null,
          reviewedByAgentId: null,
          status: 'approved',
        },
      ]);
      // The probe checks every key at once; the plan key is checked at commit in the hub, which is
      // what lets the user's own delete through, so the probe defers it here as a commit would.
      await q.rows(`SET CONSTRAINTS "lessonPlans_plan_fkey" DEFERRED`);
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [owner.user]);
      await q.rows(`SET CONSTRAINTS "lessonPlans_plan_fkey" IMMEDIATE`);
      expect(
        await q.count(
          `SELECT (SELECT count(*) FROM "lessons" WHERE "userId" = $1)
                + (SELECT count(*) FROM "lessonPlans" WHERE "userId" = $1) AS "n"`,
          [owner.user],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a table or column behind, or loses the plans written
  // before the migration.
  afterDown: async (db) => {
    expect(await exists(db, 'lessons')).toBe(false);
    expect(await exists(db, 'lessonPlans')).toBe(false);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
         WHERE table_name = 'boardPlans' AND column_name = ANY($1)`,
        [NEW_COLUMNS],
      ),
    ).toBe(0);
    expect(
      await db.rows(`SELECT "title", "body" FROM "boardPlans" WHERE "id" = ANY($1) ORDER BY "id"`, [
        [fixture.owner.plan, fixture.stranger.plan],
      ]),
    ).toEqual([
      { title: 'Old plan', body: 'by hand' },
      { title: 'Old plan', body: 'by hand' },
    ]);
  },
};

export default step;
