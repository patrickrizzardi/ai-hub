import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  user: 0,
  project: 0,
  parent: 0,
  sessionChild: 0,
  listedChild: 0,
  experimentChild: 0,
  looseChild: 0,
  orphan: 0,
};

const insertPlan = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  title: string,
  extra: { parent?: number; style?: string; styleFields?: unknown } = {},
): Promise<number> =>
  db.id(
    `INSERT INTO "boardPlans" ("userId", "projectId", "title", "parentPlanId", "style", "styleFields")
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      fixture.user,
      fixture.project,
      title,
      extra.parent ?? null,
      extra.style ?? null,
      extra.styleFields === undefined ? null : JSON.stringify(extra.styleFields),
    ],
  );

const linesOf = (listed: Array<number>): unknown => ({
  lines: [
    { key: 'L0', childPlanIds: [] },
    { key: 'L1', childPlanIds: listed },
  ],
});

const lineKeyOf = async (
  db: Parameters<NonNullable<Step['afterUp']>>[0],
  plan: number,
): Promise<unknown> =>
  (await db.one(`SELECT "lineKey" FROM "boardPlans" WHERE "id" = $1`, [plan]))['lineKey'];

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'plan-line');
    fixture.project = await newProject(db, fixture.user);
    fixture.parent = await insertPlan(db, 'strategic', { style: 'strategic' });
    fixture.sessionChild = await insertPlan(db, 'planned on a line', { parent: fixture.parent });
    await db.rows(
      `INSERT INTO "planSessions" ("userId", "sequence", "planId", "parentPlanId", "lineKey")
       VALUES ($1, 'rapid', $2, $3, 'L0')`,
      [fixture.user, fixture.sessionChild, fixture.parent],
    );
    fixture.listedChild = await insertPlan(db, 'listed on a line', { parent: fixture.parent });
    fixture.experimentChild = await insertPlan(db, 'experiment', {
      parent: fixture.parent,
      style: 'experiment',
      styleFields: { lineKey: 'L2' },
    });
    fixture.looseChild = await insertPlan(db, 'parent without a line', { parent: fixture.parent });
    fixture.orphan = await insertPlan(db, 'no parent');
    await db.rows(`UPDATE "boardPlans" SET "styleFields" = $2::jsonb WHERE "id" = $1`, [
      fixture.parent,
      JSON.stringify(linesOf([fixture.listedChild])),
    ]);
  },

  afterUp: async function highOldChildrenKeepTheirLineAndNoParentReasonStandsWithAParent(db) {
    expect(await lineKeyOf(db, fixture.sessionChild)).toBe('L0');
    expect(await lineKeyOf(db, fixture.listedChild)).toBe('L1');
    expect(await lineKeyOf(db, fixture.experimentChild)).toBe('L2');
    expect(await lineKeyOf(db, fixture.looseChild)).toBeNull();
    expect(await lineKeyOf(db, fixture.orphan)).toBeNull();
    expect(await lineKeyOf(db, fixture.parent)).toBeNull();
    const reason = `UPDATE "boardPlans" SET "noParentReason" = $2 WHERE "id" = $1`;
    const line = `UPDATE "boardPlans" SET "lineKey" = $2 WHERE "id" = $1`;
    await db.probe(async (queries) => {
      expect(await queries.refusal(reason, [fixture.orphan, 'a one-off fix'])).toBeNull();
      expect(await queries.refusal(reason, [fixture.orphan, '  '])).toBe(
        'boardPlans_noParentReason_check',
      );
      expect(await queries.refusal(reason, [fixture.listedChild, 'has a parent'])).toBe(
        'boardPlans_noParentReason_check',
      );
      expect(await queries.refusal(line, [fixture.orphan, ' '])).toBe('boardPlans_lineKey_check');
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE "table_name" = 'boardPlans' AND "column_name" IN ('lineKey', 'noParentReason')`,
      ),
    ).toBe(0);
  },
};

export default step;
