import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const insertVerdict = async (
  q: Queries,
  verdict: string,
  prNumber: number,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "prDoorVerdicts" ("userId", "projectId", "prNumber", "headSha", "verdict", "reasons")
     VALUES ($1, $2, $3, $4, $5, '[]'::jsonb)`,
    [fixture.user, fixture.project, prNumber, 'c'.repeat(40), verdict],
  );

const step: Step = {
  declares: {
    constraints: {
      'prDoorVerdicts.prDoorVerdicts_verdict_check': 'redefined: gains the value notReady',
    },
  },

  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'not ready verdicts');
    fixture.project = await newProject(db, fixture.user, 'not ready project');
  },

  // High: the new verdict accepted, a made-up one still refused
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertVerdict(q, 'notReady', 1)).toBeNull();
      expect(await insertVerdict(q, 'merge', 2)).toBe('prDoorVerdicts_verdict_check');
    });
  },

  // High: a down that fails, or loses the row, on a notReady verdict stored after the up
  beforeDown: async (db: Db) => {
    await db.rows(
      `INSERT INTO "prDoorVerdicts" ("userId", "projectId", "prNumber", "headSha", "verdict", "reasons")
       VALUES ($1, $2, 9, $3, 'notReady', '[]'::jsonb)`,
      [fixture.user, fixture.project, 'd'.repeat(40)],
    );
  },

  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "prDoorVerdicts" WHERE "projectId" = $1 AND "prNumber" = 9 AND "verdict" = 'needsChief'`,
        [fixture.project],
      ),
    ).toBe(1);
  },
};

export default step;
