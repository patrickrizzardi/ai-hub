import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startMigrationDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 50 (libraryChanges) on a database at 49 that already holds two users, each with an
 * account, an agent, a session and a rule, then rolled back and applied again. High tier
 * (migration, and the keys that keep one user's request off another user's agent or session): the
 * case names the bugs it catches. Run with the compose stack up: see harness.ts.
 */

const TARGET = '50-library-changes';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string, bind: Array<unknown> = []): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql, { bind });
  return result;
};

// The constraint a statement is refused by, or null when it succeeds.
const failure = async (sql: string, bind: Array<unknown>): Promise<string | null> =>
  rows(sql, bind).then(
    () => null,
    (error: unknown) =>
      (error as { parent?: { constraint?: string } }).parent?.constraint ?? String(error),
  );

interface World {
  user: number;
  agent: number;
  session: string;
}

const newWorld = async (email: string): Promise<World> => {
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ($1, 'x', 'u', now(), now()) RETURNING "id"`,
    [email],
  );
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, 't', now(), now(), now()) RETURNING "id"`,
    [user.id],
  );
  const [agent] = await rows(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
       "createdAt", "updatedAt")
     VALUES ($1, 'Writer', '', 'haiku', 'low', now(), now()) RETURNING "id"`,
    [user.id],
  );
  const session = crypto.randomUUID();
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), now())`,
    [session, account.id, user.id, agent.id],
  );
  await rows(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
     VALUES ($1, 'Style', 'How to write', 'Be brief.', '{"by":"ALWAYS"}', now(), now())`,
    [user.id],
  );
  return { user: user.id as number, agent: agent.id as number, session };
};

let owner: World;
let stranger: World;

const RULE = `{"name":"Style","description":"How to write","content":"Be briefer.","trigger":{"by":"ALWAYS"},"roleIds":[]}`;

// A request row with these columns over a valid pending update of the owner's.
const insert = async (columns: Record<string, unknown>): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: owner.user,
    proposerSessionId: owner.session,
    proposerAgentId: owner.agent,
    kind: 'rule',
    operation: 'update',
    targetId: 1,
    base: RULE,
    proposed: RULE,
    reason: 'shorter',
    ...columns,
  };
  const names = Object.keys(row);
  return failure(
    `INSERT INTO "libraryChanges" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const counts = async (): Promise<Array<number>> =>
  (
    await rows(
      `SELECT (SELECT count(*)::int FROM "agents") AS "a", (SELECT count(*)::int FROM "sessions") AS "s",
              (SELECT count(*)::int FROM "rules") AS "r"`,
    )
  ).flatMap((row) => [row.a, row.s, row.r]);

const tableExists = async (): Promise<boolean> =>
  (await rows(`SELECT to_regclass('"libraryChanges"') IS NOT NULL AS "exists"`))[0]
    .exists as boolean;

beforeAll(async () => {
  db = await startMigrationDatabase(TARGET);
  migrations = await import('../database/migration-utils');
  owner = await newWorld('owner@test.local');
  stranger = await newWorld('stranger@test.local');
});

afterAll(async () => {
  await db.stop();
});

describe('migration 50', () => {
  // High tier (migration; authorization by key; data integrity). Bug caught: the migration touching
  // an existing agent, session or rule; a request under one user naming another user's agent or
  // session (a key without userId); an update with no target or base, a create with a base, a
  // decided row without decidedAt or a pending one with it, or a kind, operation or status outside
  // its list let in; deleting the proposing agent or session deleting the request (the owner could
  // no longer decide it) instead of nulling its own column, or deleting the user leaving it; a
  // rollback that drops more than the new table or leaves it; an up that cannot run after its down.
  test('keeps the library, refuses a stranger’s agent or session and malformed rows, and rolls back cleanly', async () => {
    const before = await counts();
    await run(TARGET, 'up');
    expect(await counts()).toEqual(before);

    expect(await insert({})).toBeNull();
    expect(await insert({ operation: 'create', targetId: null, base: null })).toBeNull();
    expect(
      await insert({
        status: 'approved',
        decidedAt: new Date().toISOString(),
        proposerSessionId: null,
      }),
    ).toBeNull();
    expect(await insert({ proposerAgentId: stranger.agent })).toBe('libraryChanges_agent_fkey');
    expect(await insert({ proposerSessionId: stranger.session })).toBe(
      'libraryChanges_session_fkey',
    );
    expect(await insert({ targetId: null })).toBe('libraryChanges_update_has_target');
    expect(await insert({ base: null })).toBe('libraryChanges_update_has_target');
    expect(await insert({ operation: 'create', targetId: null })).toBe(
      'libraryChanges_create_has_no_base',
    );
    expect(await insert({ status: 'rejected' })).toBe('libraryChanges_decided_at');
    expect(await insert({ decidedAt: new Date().toISOString() })).toBe('libraryChanges_decided_at');
    expect(await insert({ kind: 'role' })).toBe('libraryChanges_kind_check');
    expect(await insert({ operation: 'delete' })).toBe('libraryChanges_operation_check');
    expect(await insert({ status: 'applied', decidedAt: new Date().toISOString() })).toBe(
      'libraryChanges_status_check',
    );

    await rows(`DELETE FROM "sessions" WHERE "id" = $1`, [owner.session]);
    await rows(`DELETE FROM "agents" WHERE "id" = $1`, [owner.agent]);
    expect(
      await rows(
        `SELECT "proposerAgentId", "proposerSessionId", "status" FROM "libraryChanges" ORDER BY "id"`,
      ),
    ).toEqual([
      { proposerAgentId: null, proposerSessionId: null, status: 'pending' },
      { proposerAgentId: null, proposerSessionId: null, status: 'pending' },
      { proposerAgentId: null, proposerSessionId: null, status: 'approved' },
    ]);
    await rows(`DELETE FROM "users" WHERE "id" = $1`, [owner.user]);
    expect(await rows(`SELECT count(*)::int AS "n" FROM "libraryChanges"`)).toEqual([{ n: 0 }]);

    const kept = await counts();
    await run(TARGET, 'down');
    expect(await tableExists()).toBe(false);
    expect(await counts()).toEqual(kept);
    await run(TARGET, 'up');
    expect(await tableExists()).toBe(true);
    expect(
      await failure(
        `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
         VALUES ($1, $2, 'rule', 'create', $3, 'new')`,
        [stranger.user, stranger.agent, RULE],
      ),
    ).toBeNull();
  });
});
