import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, artifactId: '' };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'chat-session-owner');
    fixture.artifactId = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, 't', 1)`,
      [fixture.artifactId, fixture.user],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = $1 AND "chatSessionId" IS NULL`,
        [fixture.artifactId],
      ),
    ).toBe(1);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "artifacts" SET "chatSessionId" = $2 WHERE "id" = $1`, [
          fixture.artifactId,
          crypto.randomUUID(),
        ]),
      ).toBe('artifacts_chatSession_fkey');
    });
  },
};

export default step;
