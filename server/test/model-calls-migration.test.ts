import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 21 (the modelCalls usage table) and migration 22 (the drop of migration 20's vector
 * columns), applied to a database holding two users, each with an agent and a session, and a
 * RELEVANCE rule with a stored vector, then rolled back and applied again. High tier (migration
 * and data integrity): each case names the bug it catches. Run with the compose stack up: see
 * harness.ts.
 */

const TRACKER = '21-model-calls';
const DROP = '22-drop-rule-embeddings';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');
// the first user's ids, and the second user's
let mine: { user: number; agent: number; session: string };
let theirs: { user: number; agent: number; session: string };

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

const owner = async (n: number): Promise<{ user: number; agent: number; session: string }> => {
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('u${n}@test.local', 'x', 'u', now(), now()) RETURNING "id"`,
  );
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES (${user.id}, 't', now(), now(), now()) RETURNING "id"`,
  );
  const [agent] = await rows(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort", "tools",
       "createdAt", "updatedAt")
     VALUES (${user.id}, 'a', 'd', 'haiku', 'low', '{}', now(), now()) RETURNING "id"`,
  );
  const session = crypto.randomUUID();
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "createdAt", "updatedAt")
     VALUES ('${session}', ${account.id}, ${user.id}, ${agent.id}, now(), now())`,
  );
  return { user: user.id, agent: agent.id, session };
};

const insertCall = async (
  userId: number,
  agentId: number | null,
  sessionId: string | null,
  outcome = 'ok',
): Promise<number> => {
  const [row] = await rows(
    `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "sessionId", "model", "outcome",
       "timeoutMs", "latencyMs", "ruleCount", "pickedRuleIds")
     VALUES ('relevance', ${userId}, ${agentId ?? 'NULL'},
       ${sessionId === null ? 'NULL' : `'${sessionId}'`}, 'm', '${outcome}', 2500, 1200, 3, '{4,5}')
     RETURNING "id"`,
  );
  return row.id;
};

const columnsOf = async (table: string, names: Array<string>): Promise<Array<string>> =>
  (
    await rows(
      `SELECT "column_name" FROM information_schema.columns
       WHERE "table_name" = '${table}' AND "column_name" IN (${names.map((n) => `'${n}'`).join(',')})
       ORDER BY "column_name"`,
    )
  ).map((row) => row.column_name);

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TRACKER) break;
    await run(name, 'up');
  }
  mine = await owner(1);
  theirs = await owner(2);
  await rows(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt",
       "updatedAt", "embedding", "embeddingModel")
     VALUES (${mine.user}, 'relevant', 'd', 'c', '{"by":"RELEVANCE"}', now(), now(), '\\x00010203',
       'recipe-1')`,
  );
  await run(TRACKER, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 21, the model call record', () => {
  // Bug caught: an outcome outside ok, timeout and error stored, which the summary's counts would
  // silently leave out.
  test('refuses an unknown outcome', async () => {
    await expect(insertCall(mine.user, mine.agent, mine.session, 'maybe')).rejects.toThrow();
    expect(await insertCall(mine.user, mine.agent, mine.session, 'timeout')).toBeGreaterThan(0);
  });

  // Bug caught: a row naming another user's agent or session, so one user's usage lands in the
  // history of another's.
  test.each([
    ["another user's agent", () => insertCall(mine.user, theirs.agent, null)],
    ["another user's session", () => insertCall(mine.user, null, theirs.session)],
  ])('refuses %s', async (_case, insert) => {
    await expect(insert()).rejects.toThrow();
  });

  // Bug caught: deleting an agent or a session deleting the usage it caused (the spend history is
  // the user's), or nulling the row's userId with it, so the summary loses the call.
  test('keeps the row when its agent and session are deleted', async () => {
    const id = await insertCall(mine.user, mine.agent, mine.session);
    await rows(`DELETE FROM "sessions" WHERE "id" = '${mine.session}'`);
    await rows(`DELETE FROM "agents" WHERE "id" = ${mine.agent}`);
    const [row] = await rows(
      `SELECT "userId", "agentId", "sessionId", "pickedRuleIds" FROM "modelCalls" WHERE "id" = ${id}`,
    );
    expect(row).toEqual({
      userId: mine.user,
      agentId: null,
      sessionId: null,
      pickedRuleIds: [4, 5],
    });
  });

  // Bug caught: a down migration that fails, and an up that cannot be applied again after it.
  test('rolls back and applies again', async () => {
    await run(TRACKER, 'down');
    expect(await rows(`SELECT to_regclass('"modelCalls"') AS t`)).toEqual([{ t: null }]);
    await run(TRACKER, 'up');
    expect(await insertCall(theirs.user, theirs.agent, theirs.session)).toBeGreaterThan(0);
  });
});

describe('migration 22, the drop of the rule vectors', () => {
  const VECTOR_COLUMNS = ['embedding', 'embeddingModel'];
  const triggerCount = async (): Promise<number> =>
    (
      await rows(
        `SELECT count(*) AS n FROM pg_trigger WHERE tgname = 'rules_reset_embedding'
         UNION ALL SELECT count(*) FROM pg_proc WHERE proname = 'reset_rule_embedding'`,
      )
    ).reduce((sum, row) => sum + Number(row.n), 0);

  // Bug caught: the drop losing a rule with its vector columns, leaving the trigger or its function
  // behind (every rule edit would then fail on columns that are gone), or failing on a database
  // where it already ran or where migration 20's objects were never there.
  test('drops the columns, trigger and function, keeps the rules, and runs again', async () => {
    expect(await columnsOf('rules', VECTOR_COLUMNS)).toEqual(VECTOR_COLUMNS);
    await run(DROP, 'up');
    expect(await columnsOf('rules', VECTOR_COLUMNS)).toEqual([]);
    expect(await triggerCount()).toBe(0);
    expect(await rows(`SELECT "name" FROM "rules"`)).toEqual([{ name: 'relevant' }]);
    await rows(`UPDATE "rules" SET "content" = 'c2' WHERE "name" = 'relevant'`);
    await run(DROP, 'up');
  });

  // Bug caught: a down that does not restore what migration 20's own down drops, so rolling back
  // past 20 fails.
  test('rolls back to what migration 20 made, and past it', async () => {
    await run(DROP, 'down');
    expect(await columnsOf('rules', VECTOR_COLUMNS)).toEqual(VECTOR_COLUMNS);
    expect(await triggerCount()).toBe(2);
    await rows(`UPDATE "rules" SET "embeddingModel" = 'r' WHERE "name" = 'relevant'`);
    await rows(`UPDATE "rules" SET "content" = 'c3' WHERE "name" = 'relevant'`);
    expect(await rows(`SELECT "embeddingModel" FROM "rules"`)).toEqual([{ embeddingModel: null }]);
    await run(TRACKER, 'down');
    await run('20-rule-embeddings', 'down');
    expect(await columnsOf('rules', VECTOR_COLUMNS)).toEqual([]);
    await run('20-rule-embeddings', 'up');
    await run(TRACKER, 'up');
    await run(DROP, 'up');
    expect(await columnsOf('rules', VECTOR_COLUMNS)).toEqual([]);
  });
});
