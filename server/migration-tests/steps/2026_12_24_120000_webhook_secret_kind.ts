import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, secretBefore: 0 };
const NONCE = Buffer.alloc(12, 1);

const step: Step = {
  declares: {
    constraints: {
      'secrets.secrets_kind_check': "widened to take 'webhook'",
      'secretEvents.secretEvents_kind_check': "widened to take 'webhook'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'webhook owner');
    fixture.secretBefore = await db.id(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "createdAt", "updatedAt")
       VALUES ($1, 'git', 'GitHub token', $2, $3, 1, false, now(), now())`,
      [fixture.user, Buffer.alloc(20, 3), NONCE],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "kind", "name" FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]),
    ).toEqual({ kind: 'git', name: 'GitHub token' });
    await db.probe(async (queries) => {
      const insert = async (name: string): Promise<string | null> =>
        queries.refusal(
          `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
             "multiline", "createdAt", "updatedAt")
           VALUES ($1, 'webhook', $2, $3, $4, 1, false, now(), now())`,
          [fixture.user, name, Buffer.alloc(20, 2), NONCE],
        );
      expect(await insert('GitHub webhook secret')).toBeNull();
      expect(await insert('GitHub webhook secret')).toBe('secrets_user_kind_name_key');
      expect(
        await queries.refusal(
          `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
           VALUES ($1, NULL, 'webhook', 'created', 'GitHub webhook secret')`,
          [fixture.user],
        ),
      ).toBeNull();
    });
  },

  beforeDown: async (db) => {
    await db.rows(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "createdAt", "updatedAt")
       VALUES ($1, 'webhook', 'GitHub webhook secret', $2, $3, 1, false, now(), now())`,
      [fixture.user, Buffer.alloc(20, 2), NONCE],
    );
  },

  afterDown: async (db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secrets" WHERE "kind" = 'webhook'`),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secrets" WHERE "id" = $1`, [
        fixture.secretBefore,
      ]),
    ).toBe(1);
    expect(
      await db.refusal(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "createdAt", "updatedAt")
         VALUES ($1, 'webhook', 'again', $2, $3, 1, false, now(), now())`,
        [fixture.user, Buffer.alloc(20, 2), NONCE],
      ),
    ).toBe('secrets_kind_check');
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [fixture.secretBefore]);
  },
};

export default step;
