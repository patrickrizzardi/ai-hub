import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 69 (secrets, secretEvents, and accounts' name, isDefault and secretId in place of
 * token), over a user with one account that has plan limits, a project on it and a session, and a
 * second user with two accounts. High tier (secrets, data integrity, a migration): the constraints
 * here are what keep a token on its own user's rows and a user to one default account whatever the
 * application does.
 */

const MIGRATION = '69-secrets';

const fixture = { solo: 0, soloAccount: 0, project: 0, pair: 0, older: 0, newer: 0, session: '' };

const errorOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const NONCE = `'\\x000102030405060708090a0b'::bytea`;

const tokenColumn = async (q: Queries): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE "table_name" = 'accounts' AND "column_name" = 'token'`,
  );

// A secret row as the store writes one, with a fake ciphertext: the database never reads it.
const secretSql = (fields: {
  user: string;
  kind: string;
  name: string;
  project?: string;
  env?: string;
  nonce?: string;
}): string =>
  `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
     "multiline", "projectId", "envName", "createdAt", "updatedAt")
   VALUES (${fields.user}, '${fields.kind}', '${fields.name}', '\\x0102030405'::bytea,
     ${fields.nonce ?? NONCE}, 1, false, ${fields.project ?? 'NULL'}, ${fields.env ?? 'NULL'},
     now(), now())`;

// Bug caught: each refusal below let through, so a value could land on the wrong user's project,
// under a name or variable the store promises is unique, with a malformed nonce, or under an
// account of another user; a secret an account runs on deleted from under it; a project's
// secrets kept after it is deleted; or the change log emptied when its secret goes.
const refusals = async (db: Db): Promise<void> => {
  const other = String(fixture.pair);
  const solo = String(fixture.solo);
  const project = String(fixture.project);
  await db.probe(async (q) => {
    const refused = [
      await q.refusal(secretSql({ user: solo, kind: 'token', name: 'x' })),
      await q.refusal(secretSql({ user: solo, kind: 'project', name: 'x' })),
      await q.refusal(
        secretSql({ user: solo, kind: 'git', name: 'GitHub token', project, env: `'A'` }),
      ),
      await q.refusal(secretSql({ user: solo, kind: 'project', name: 'x', project, env: `'a'` })),
      await q.refusal(secretSql({ user: other, kind: 'project', name: 'x', project, env: `'A'` })),
      await q.refusal(secretSql({ user: solo, kind: 'git', name: 'My token' })),
      await q.refusal(secretSql({ user: solo, kind: 'model', name: ' ' })),
      await q.refusal(secretSql({ user: solo, kind: 'model', name: 'x', nonce: `'\\x00'` })),
    ];
    expect(refused).toEqual([
      'secrets_kind_check',
      'secrets_scope_check',
      'secrets_scope_check',
      'secrets_env_name_check',
      'secrets_project_fkey',
      'secrets_git_name_check',
      'secrets_name_check',
      'secrets_nonce_check',
    ]);

    await q.rows(secretSql({ user: solo, kind: 'git', name: 'GitHub token' }));
    const env = await q.id(
      secretSql({ user: solo, kind: 'project', name: 'Key', project, env: `'API_KEY'` }),
    );
    const model = await q.id(secretSql({ user: solo, kind: 'model', name: 'Claude' }));
    const theirs = await q.id(secretSql({ user: other, kind: 'model', name: 'Claude' }));
    expect([
      await q.refusal(secretSql({ user: solo, kind: 'git', name: 'GitHub token' })),
      await q.refusal(secretSql({ user: solo, kind: 'model', name: 'Claude' })),
      await q.refusal(
        secretSql({ user: solo, kind: 'project', name: 'Other', project, env: `'API_KEY'` }),
      ),
      await q.refusal(secretSql({ user: solo, kind: 'project', name: 'Key', project, env: `'B'` })),
      await q.refusal(`UPDATE "accounts" SET "secretId" = $1 WHERE "id" = $2`, [
        theirs,
        fixture.soloAccount,
      ]),
      await q.refusal(`UPDATE "accounts" SET "isDefault" = true WHERE "id" = $1`, [fixture.newer]),
      await q.refusal(`UPDATE "accounts" SET "name" = 'Claude' WHERE "id" = $1`, [fixture.newer]),
    ]).toEqual([
      'secrets_user_kind_name_key',
      'secrets_user_kind_name_key',
      'secrets_project_env_name_key',
      'secrets_project_name_key',
      'accounts_secret_fkey',
      'accounts_one_default_key',
      'accounts_userId_name_key',
    ]);

    await q.rows(`UPDATE "accounts" SET "secretId" = $1 WHERE "id" = $2`, [
      model,
      fixture.soloAccount,
    ]);
    expect(await q.refusal(`DELETE FROM "secrets" WHERE "id" = $1`, [model])).toBe(
      'accounts_secret_fkey',
    );
    await q.rows(
      `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name", "projectId")
       VALUES ($1, $2, 'project', 'created', 'Key', $3)`,
      [fixture.solo, env, fixture.project],
    );
    await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
    expect(
      await q.rows(
        `SELECT (SELECT count(*)::int FROM "secrets" WHERE "id" = $1) AS "secrets",
                (SELECT count(*)::int FROM "secretEvents" WHERE "secretId" = $1) AS "events"`,
        [env],
      ),
    ).toEqual([{ secrets: 0, events: 1 }]);
  });
};

const step: Step = {
  // token held '' on every row (the seed script of the time wrote it) and nothing read it; agents then ran on the environment's token
  declares: {
    columns: { 'accounts.token': 'nothing reads it; tokens move to the sealed secrets table' },
  },

  seed: async (db) => {
    fixture.solo = await newUser(db, 'solo');
    fixture.soloAccount = await newAccount(db, fixture.solo);
    await db.rows(`UPDATE "accounts" SET "planLimits" = $1 WHERE "id" = $2`, [
      JSON.stringify({
        fiveHour: null,
        sevenDay: { percent: 34, resetsAt: null },
        measuredAt: 'x',
      }),
      fixture.soloAccount,
    ]);
    fixture.project = await db.id(
      `INSERT INTO "projects" ("userId", "accountId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, $2, 'Storefront', $3, now(), now())`,
      [fixture.solo, fixture.soloAccount, `/workspaces/${crypto.randomUUID()}`],
    );
    fixture.session = await newSession(db, {
      accountId: fixture.soloAccount,
      userId: fixture.solo,
    });
    fixture.pair = await newUser(db, 'pair');
    fixture.older = await newAccount(db, fixture.pair);
    fixture.newer = await newAccount(db, fixture.pair);

    // Bug caught: an up that drops accounts.token while an account holds a token in it, losing it
    // unseen, or that refuses without the count, or changes anything before it refuses.
    await db.probe(async (q) => {
      await q.rows(`UPDATE "accounts" SET "token" = 'sk-ant-oat01-held' WHERE "id" IN ($1, $2)`, [
        fixture.soloAccount,
        fixture.newer,
      ]);
      expect(await errorOf(q.migrate(MIGRATION, 'up'))).toBe(
        'Cannot run migration 69: 2 accounts hold a token in accounts.token, which this migration ' +
          "drops. Note each token so it can be entered again on its account's Secrets card once " +
          "the new hub is up, set accounts.token to '' on those rows, then migrate again.",
      );
      expect(await tokenColumn(q)).toBe(1);
    });
  },

  // Bug caught: an account lost, its plan limits or project or session dropped, an existing account
  // left without a name or with no default (no session could start), a user given two defaults or
  // two accounts one name, or the token column left behind.
  afterUp: async (db) => {
    expect(await tokenColumn(db)).toBe(0);
    expect(
      await db.rows(
        `SELECT "a"."id", "a"."name", "a"."isDefault", "a"."secretId",
                "a"."planLimits"->'sevenDay'->>'percent' AS "percent",
                (SELECT count(*)::int FROM "projects" WHERE "accountId" = "a"."id") AS "projects",
                (SELECT count(*)::int FROM "sessions" WHERE "accountId" = "a"."id") AS "sessions"
           FROM "accounts" AS "a" WHERE "a"."userId" IN ($1, $2) ORDER BY "a"."id"`,
        [fixture.solo, fixture.pair],
      ),
    ).toEqual([
      {
        id: fixture.soloAccount,
        name: 'Claude',
        isDefault: true,
        secretId: null,
        percent: '34',
        projects: 1,
        sessions: 1,
      },
      ...[
        [fixture.older, 'Claude', true],
        [fixture.newer, 'Claude 2', false],
      ].map(([id, name, isDefault]) => ({
        id,
        name,
        isDefault,
        secretId: null,
        percent: null,
        projects: 0,
        sessions: 0,
      })),
    ]);
    await refusals(db);
  },

  // Bug caught: a down that drops stored secrets with no way back instead of refusing, with the
  // count, while any is stored; or one that changes anything before it refuses.
  beforeDown: async (db) => {
    const id = await db.id(
      secretSql({ user: String(fixture.solo), kind: 'git', name: 'GitHub token' }),
    );
    expect(await errorOf(db.migrate(MIGRATION, 'down'))).toBe(
      'Cannot roll back migration 69: 1 secret is stored, and the rollback would drop every value ' +
        'with no way back. Keep each value somewhere of your own first (the hub never shows one), ' +
        'then set accounts."secretId" to null, delete every row of secrets, and roll back again.',
    );
    expect(await db.count(`SELECT count(*)::int AS "n" FROM "secrets"`)).toBe(1);
    expect(await tokenColumn(db)).toBe(0);
    // the owner deletes the stored secrets, as the refusal asks, so the down can run
    await db.rows(`DELETE FROM "secrets" WHERE "id" = $1`, [id]);
  },

  // Bug caught: a rollback that loses an account or its plan limits, or brings token back
  // nullable or without a value, so the code before this migration fails to read the rows.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT "token", "planLimits" IS NOT NULL AS "limits" FROM "accounts"
          WHERE "userId" IN ($1, $2) ORDER BY "id"`,
        [fixture.solo, fixture.pair],
      ),
    ).toEqual([
      { token: '', limits: true },
      { token: '', limits: false },
      { token: '', limits: false },
    ]);
    expect(
      await db.rows(
        `SELECT "is_nullable" FROM "information_schema"."columns"
          WHERE "table_name" = 'accounts' AND "column_name" = 'token'`,
      ),
    ).toEqual([{ is_nullable: 'NO' }]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('secrets', 'secretEvents')`,
      ),
    ).toBe(0);
  },
};

export default step;
