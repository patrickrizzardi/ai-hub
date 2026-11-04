import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 74 (secrets."plain", and the change log's 'made-plain' and 'made-secret' lines), over a
 * user with a GitHub token, a project variable and a change-log line from before it. High tier
 * (secrets, data integrity, a migration): the check is what keeps a token out of the plain set,
 * and so in the scrubbing set, whatever the application does.
 */

const fixture = { owner: 0, project: 0, git: 0, variable: 0 };

const NONCE = `'\\x000102030405060708090a0b'::bytea`;

// A secret row as the store writes one, with a fake ciphertext: the database never reads it. With
// `plain`, the row sets the column (which exists from this migration on).
const secretSql = (kind: string, name: string, env: string | null, plain?: boolean): string =>
  `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
     "multiline", "projectId", "envName", "createdAt", "updatedAt"${plain === undefined ? '' : ', "plain"'})
   VALUES (${fixture.owner}, '${kind}', '${name}', '\\x0102030405'::bytea, ${NONCE}, 1, false,
     ${env === null ? 'NULL' : fixture.project}, ${env === null ? 'NULL' : `'${env}'`}, now(), now()${plain === undefined ? '' : `, ${plain}`})`;

const eventSql = (action: string): string =>
  `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name", "envName", "projectId")
   VALUES (${fixture.owner}, ${fixture.variable}, 'project', '${action}', 'Database', 'DB_NAME',
     ${fixture.project})`;

const plainColumn = async (q: Queries): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
      WHERE "table_name" = 'secrets' AND "column_name" = 'plain'`,
  );

const actions = async (db: Db): Promise<Array<string>> =>
  (
    await db.rows(`SELECT "action" FROM "secretEvents" WHERE "userId" = $1 ORDER BY "id"`, [
      fixture.owner,
    ])
  ).map((row) => String(row['action']));

const step: Step = {
  declares: {
    constraints: {
      'secretEvents.secretEvents_action_check': "widened to take 'made-plain' and 'made-secret'",
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.project = await db.id(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
       VALUES ($1, 'Storefront', $2, now(), now())`,
      [fixture.owner, `/workspaces/${crypto.randomUUID()}`],
    );
    fixture.git = await db.id(secretSql('git', 'GitHub token', null));
    fixture.variable = await db.id(secretSql('project', 'Database', 'DB_NAME'));
    await db.rows(eventSql('created'));
  },

  // Bug caught: an existing secret coming out plain (its value would leave the scrubbing set and
  // show on the page); a GitHub or Claude token allowed to be plain; a project variable refused
  // plain; the flip lines refused by the log, or an action outside the list let in.
  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "id", "plain" FROM "secrets" WHERE "userId" = $1 ORDER BY "id"`, [
        fixture.owner,
      ]),
    ).toEqual([
      { id: fixture.git, plain: false },
      { id: fixture.variable, plain: false },
    ]);
    await db.probe(async (q) => {
      expect([
        await q.refusal(`UPDATE "secrets" SET "plain" = true WHERE "id" = $1`, [fixture.git]),
        await q.refusal(secretSql('model', 'Claude', null, true)),
        await q.refusal(`UPDATE "secrets" SET "plain" = true WHERE "id" = $1`, [fixture.variable]),
        await q.refusal(eventSql('made-plain')),
        await q.refusal(eventSql('made-secret')),
        await q.refusal(eventSql('made-public')),
      ]).toEqual([
        'secrets_plain_check',
        'secrets_plain_check',
        null,
        null,
        null,
        'secretEvents_action_check',
      ]);
    });
  },

  // The variable made plain and back, with its two lines, so the down runs over a plain row and
  // over the lines its narrowed check refuses.
  beforeDown: async (db) => {
    await db.rows(`UPDATE "secrets" SET "plain" = true WHERE "id" = $1`, [fixture.variable]);
    await db.rows(eventSql('made-plain'));
    await db.rows(eventSql('made-secret'));
  },

  // Bug caught: a down that fails on a plain row or on the flip lines, deletes a line of another
  // action with them, loses the variable, or leaves the column or the widened check behind.
  afterDown: async (db) => {
    expect(await plainColumn(db)).toBe(0);
    expect(await actions(db)).toEqual(['created']);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secrets" WHERE "id" IN ($1, $2)`, [
        fixture.git,
        fixture.variable,
      ]),
    ).toBe(2);
    expect(await db.refusal(eventSql('made-plain'))).toBe('secretEvents_action_check');
    // migration 69's down refuses while any secret is stored, so these go, as its refusal asks
    await db.rows(`DELETE FROM "secrets" WHERE "userId" = $1`, [fixture.owner]);
  },
};

export default step;
