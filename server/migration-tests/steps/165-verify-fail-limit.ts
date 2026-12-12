import { expect } from 'bun:test';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0, agent: 0, card: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'verify fail limit owner');
    fixture.project = await newProject(db, fixture.user, 'verify fail limit project');
    fixture.agent = await newAgent(db, fixture.user, 'verify fail limit agent');
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
    await db.rows(
      `INSERT INTO "taskVerifications" ("userId", "taskId", "round", "agentId", "lens", "sessionId")
       VALUES ($1, $2, 1, $3, 'code', gen_random_uuid())`,
      [fixture.user, fixture.card, fixture.agent],
    );
  },
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "projects" WHERE "id" = $1 AND "verifyFailLimit" = 3`,
        [fixture.project],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "taskVerifications"
          WHERE "taskId" = $1 AND "worktreeBranch" IS NULL`,
        [fixture.card],
      ),
    ).toBe(1);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "projects" SET "verifyFailLimit" = 0 WHERE "id" = $1`, [
          fixture.project,
        ]),
      ).toBe('projects_verifyFailLimit_check');
      expect(
        await q.refusal(`UPDATE "projects" SET "verifyFailLimit" = NULL WHERE "id" = $1`, [
          fixture.project,
        ]),
      ).toBeNull();
    });
  },
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE (table_name = 'projects' AND column_name = 'verifyFailLimit')
             OR (table_name = 'taskVerifications' AND column_name = 'worktreeBranch')`,
      ),
    ).toBe(0);
  },
};

export default step;
