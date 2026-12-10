import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0 };

const insertComment = async (
  q: Queries,
  fields: { prNumber?: number; commentId?: number | null; bodyHash?: string | null },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "prProofComments" ("userId", "projectId", "prNumber", "commentId", "bodyHash")
     VALUES ($1, $2, $3, $4, $5)`,
    [
      fixture.user,
      fixture.project,
      fields.prNumber ?? 7,
      fields.commentId === undefined ? 1001 : fields.commentId,
      fields.bodyHash === undefined ? 'hash' : fields.bodyHash,
    ],
  );

const step: Step = {
  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'proof comments');
    fixture.project = await newProject(db, fixture.user, 'proof comment project');
  },

  // High: a second row for one pull request (two comments on it), a comment id without the hash of
  // what it holds, and rows that outlive their project.
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertComment(q, {})).toBeNull();
      expect(await insertComment(q, {})).toBe('prProofComments_pull_key');
      expect(await insertComment(q, { prNumber: 8, bodyHash: null })).toBe(
        'prProofComments_written_check',
      );
      expect(await insertComment(q, { prNumber: 0 })).toBe('prProofComments_prNumber_check');
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "prProofComments" WHERE "userId" = $1`, [
          fixture.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves the table behind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'prProofComments'`,
      ),
    ).toBe(0);
  },
};

export default step;
