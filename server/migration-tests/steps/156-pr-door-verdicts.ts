import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const insertVerdict = async (
  q: Queries,
  fields: { prNumber?: number; headSha?: string; verdict?: string; reasons?: string },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "prDoorVerdicts" ("userId", "projectId", "prNumber", "headSha", "verdict", "reasons")
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      fixture.user,
      fixture.project,
      fields.prNumber ?? 7,
      fields.headSha ?? 'a'.repeat(40),
      fields.verdict ?? 'noProof',
      fields.reasons ?? '[]',
    ],
  );

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'verdicts');
    fixture.project = await newProject(db, fixture.user, 'verdict project');
  },

  // High: a second verdict for one head (the key that makes a new push a new row and a recompute an
  // upsert), a verdict outside the three, a head that is not a full SHA, reasons that are not a
  // list, and rows that outlive their project.
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertVerdict(q, {})).toBeNull();
      expect(await insertVerdict(q, { headSha: 'b'.repeat(40) })).toBeNull();
      expect(await insertVerdict(q, {})).toBe('prDoorVerdicts_head_key');
      expect(await insertVerdict(q, { verdict: 'merge', prNumber: 8 })).toBe(
        'prDoorVerdicts_verdict_check',
      );
      expect(await insertVerdict(q, { headSha: 'abc', prNumber: 8 })).toBe(
        'prDoorVerdicts_headSha_check',
      );
      expect(await insertVerdict(q, { reasons: '{}', prNumber: 8 })).toBe(
        'prDoorVerdicts_reasons_check',
      );
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "prDoorVerdicts" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves the table behind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'prDoorVerdicts'`,
      ),
    ).toBe(0);
  },
};

export default step;
