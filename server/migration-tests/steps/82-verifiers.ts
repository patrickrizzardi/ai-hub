import { expect } from 'bun:test';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 82 (verifier lenses, allowed lists, card lenses, verdicts, spike time box), over an
 * agent, a plan and a card from before it. High tier (migration). A pure add: what matters is that
 * nothing old reads as a verifier, an override or a card with lenses, and that the checks keep a
 * lens a short label and a verdict one of three words.
 */

const fixture = { user: 0, agent: 0, plan: 0, card: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'old');
    fixture.plan = await db.id(
      `INSERT INTO "boardPlans" ("userId", "projectId", "title") VALUES ($1, $2, 'P')`,
      [fixture.user, await newProject(db, fixture.user)],
    );
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
  },

  // Bug caught: a default that makes an old agent a verifier, an old plan override the org's list,
  // or an old card ask for lenses; a check that lets a sentence in as a lens or a made-up verdict.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT a."verifierLens", p."verifierAgentIds", t."verifyLenses", t."failedVerifications", t."timeBoxAt"
           FROM "agents" a, "boardPlans" p, "tasks" t
          WHERE a."id" = $1 AND p."id" = $2 AND t."id" = $3`,
        [fixture.agent, fixture.plan, fixture.card],
      ),
    ).toEqual([
      {
        verifierLens: null,
        verifierAgentIds: null,
        verifyLenses: [],
        failedVerifications: 0,
        timeBoxAt: null,
      },
    ]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "agents" SET "verifierLens" = 'Checks Security' WHERE "id" = $1`, [
          fixture.agent,
        ]),
      ).toBe('agents_verifierLens_check');
      expect(
        await q.refusal(`UPDATE "agents" SET "verifierLens" = 'security' WHERE "id" = $1`, [
          fixture.agent,
        ]),
      ).toBeNull();
      const verdict = async (value: string): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "taskVerifications" ("userId", "taskId", "round", "agentId", "lens", "sessionId", "verdict")
           VALUES ($1, $2, 1, $3, 'security', gen_random_uuid(), $4)`,
          [fixture.user, fixture.card, fixture.agent, value],
        );
      expect(await verdict('maybe')).toBe('taskVerifications_verdict_check');
      expect(await verdict('pass')).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves a column or a table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE (table_name = 'agents' AND column_name = 'verifierLens')
             OR (table_name = 'boardPlans' AND column_name = 'verifierAgentIds')
             OR (table_name = 'tasks' AND column_name IN ('verifyLenses', 'failedVerifications', 'timeBoxAt'))
             OR table_name IN ('orgSettings', 'taskVerifications')`,
      ),
    ).toBe(0);
  },
};

export default step;
