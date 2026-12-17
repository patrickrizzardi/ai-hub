import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { sessionId: '' };

const countedRows = async (db: Queries): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM "sessionMessages"
      WHERE "sessionId" = $1 AND ("entryCount" IS NOT NULL OR "entryCountVersion" IS NOT NULL)`,
    [fixture.sessionId],
  );

const step: Step = {
  seed: async (db) => {
    const owner = await newUser(db, 'numbering owner');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, owner),
      userId: owner,
    });
    await db.rows(
      `INSERT INTO "sessionMessages" ("sessionId", "subpath", "type", "payload", "createdAt")
       VALUES ($1, '', 'user', '{"type":"user","message":{"role":"user","content":"hello"}}', now())`,
      [fixture.sessionId],
    );
  },
  afterUp: async (db) => {
    expect(await countedRows(db)).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessionMessages" WHERE "sessionId" = $1`, [
        fixture.sessionId,
      ]),
    ).toBe(1);
    await db.probe(async (probeQuery) => {
      const insertUse = `INSERT INTO "sessionToolUses" ("sessionId", "toolId", "name", "startedAt")
        VALUES ($1, 'toolu_1', 'Bash', '2026-12-16T00:00:00.000Z')`;
      expect(await probeQuery.refusal(insertUse, [fixture.sessionId])).toBeNull();
      expect(await probeQuery.refusal(insertUse, [fixture.sessionId])).toBe('sessionToolUses_pkey');
      expect(await probeQuery.refusal(insertUse, [crypto.randomUUID()])).toBe(
        'sessionToolUses_sessionId_fkey',
      );
    });
  },
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'sessionMessages' AND column_name IN ('entryCount', 'entryCountVersion')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'sessionToolUses'`,
      ),
    ).toBe(0);
  },
};

export default step;
