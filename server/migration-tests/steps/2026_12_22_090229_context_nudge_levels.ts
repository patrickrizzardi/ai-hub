import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const MIGRATION = '2026_12_22_090229_context_nudge_levels';
const fixture = { owner: 0, session: '' };

const CARRY_OVER: Array<{ stored: number | null; levels: Array<number> | null }> = [
  { stored: null, levels: null },
  { stored: 0, levels: [] },
  { stored: 50_000, levels: [50_000, 500_000] },
  { stored: 499_999, levels: [499_999, 500_000] },
  { stored: 500_000, levels: [500_000] },
  { stored: 800_000, levels: [800_000] },
];

const settingsColumns = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "column_name" FROM "information_schema"."columns"
     WHERE "table_name" = 'hubSettings' AND "column_name" LIKE 'contextNudge%'
     ORDER BY "column_name"`,
  );

const step: Step = {
  declares: {
    columns: {
      'hubSettings.contextNudgeTokens':
        'replaced by the contextNudgeLevels list; its value is carried over as the first size',
    },
  },

  seed: async (db) => {
    await db.rows(`UPDATE "hubSettings" SET "contextNudgeTokens" = 300000`);
    fixture.owner = await newUser(db, 'owner');
    const accountId = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId, userId: fixture.owner });
  },

  afterUp: async (db) => {
    expect(await db.rows(`SELECT "contextNudgeLevels" FROM "hubSettings"`)).toEqual([
      { contextNudgeLevels: [300_000, 500_000] },
    ]);
    expect(await db.rows(`SELECT "contextNudgeEveryTokens" FROM "hubSettings"`)).toEqual([
      { contextNudgeEveryTokens: null },
    ]);
    expect(await settingsColumns(db)).toEqual([
      { column_name: 'contextNudgeEveryTokens' },
      { column_name: 'contextNudgeLevels' },
    ]);
    expect(
      await db.rows(`SELECT "contextNudgedLevel" FROM "sessions" WHERE "id" = $1`, [
        fixture.session,
      ]),
    ).toEqual([{ contextNudgedLevel: null }]);
    await db.probe(async (q) => {
      for (const { stored, levels } of CARRY_OVER) {
        await q.migrate(MIGRATION, 'down');
        await q.rows(`UPDATE "hubSettings" SET "contextNudgeTokens" = $1`, [stored]);
        await q.migrate(MIGRATION, 'up');
        expect([stored, await q.rows(`SELECT "contextNudgeLevels" FROM "hubSettings"`)]).toEqual([
          stored,
          [{ contextNudgeLevels: levels }],
        ]);
      }
    });
  },

  afterDown: async (db) => {
    expect(await db.rows(`SELECT "contextNudgeTokens" FROM "hubSettings"`)).toEqual([
      { contextNudgeTokens: 300_000 },
    ]);
    expect(await settingsColumns(db)).toEqual([{ column_name: 'contextNudgeTokens' }]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
         WHERE "table_name" = 'sessions' AND "column_name" = 'contextNudgedLevel'`,
      ),
    ).toBe(0);
    await db.probe(async (q) => {
      for (const { stored, levels } of CARRY_OVER) {
        await q.migrate(MIGRATION, 'up');
        await q.rows(`UPDATE "hubSettings" SET "contextNudgeLevels" = $1`, [levels]);
        await q.migrate(MIGRATION, 'down');
        expect([levels, await q.rows(`SELECT "contextNudgeTokens" FROM "hubSettings"`)]).toEqual([
          levels,
          [{ contextNudgeTokens: levels === null ? null : (levels[0] ?? 0) }],
        ]);
        await q.rows(`UPDATE "hubSettings" SET "contextNudgeTokens" = $1`, [stored]);
      }
    });
  },
};

export default step;
