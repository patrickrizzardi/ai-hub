import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 17 (sessions gain userId, agentId and projectId), applied to a database that already
 * holds sessions with transcripts, then rolled back and applied again. High tier (migration and
 * data integrity): each case below names the bug it catches. Run with the compose stack up: see
 * harness.ts.
 */

const TARGET = '17-session-owners';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql);
  return result;
};

// The id of the one row an INSERT ... RETURNING "id" made.
const insert = async (sql: string): Promise<number> => {
  const [first] = await rows(`${sql} RETURNING "id"`);
  // oxlint-disable-next-line typescript/no-unsafe-member-access -- see rows
  return Number(first.id);
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

const sessionColumns = async (): Promise<Array<string>> =>
  (
    await rows(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'sessions' ORDER BY 1`,
    )
  ).map((row: { column_name: string }) => row.column_name);

// Two users, each with an account, an agent and a project, and a session per user written before
// the migration, one of them with a transcript.
const fixture = {
  users: [0, 0],
  accounts: [0, 0],
  agents: [0, 0],
  projects: [0, 0],
  sessions: [crypto.randomUUID(), crypto.randomUUID()],
};

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  for (const i of [0, 1]) {
    fixture.users[i] = await insert(
      `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('u${i}@test.local', 'x', 'u${i}', now(), now())`,
    );
    const user = fixture.users[i];
    fixture.accounts[i] = await insert(
      `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES (${user}, 't', now(), now(), now())`,
    );
    fixture.agents[i] = await insert(
      `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort", "createdAt", "updatedAt")
     VALUES (${user}, 'a${i}', '', 'haiku', 'low', now(), now())`,
    );
    fixture.projects[i] = await insert(
      `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES (${user}, 'p${i}', '/w/p${i}', now(), now())`,
    );
    await rows(
      `INSERT INTO "sessions" ("id", "accountId", "title", "contextTokens", "contextWindow", "createdAt", "updatedAt")
     VALUES ('${fixture.sessions[i]}', ${fixture.accounts[i]}, 'old ${i}', 1200, 200000, now(), now())`,
    );
  }
  await rows(
    `INSERT INTO "sessionMessages" ("sessionId", "type", "payload", "createdAt")
     VALUES ('${fixture.sessions[0]}', 'user', '{"text":"hello"}', now())`,
  );
  await run(TARGET, 'up');
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

// A session of user `owner` using user `owner`'s account, agent and project, with one of them
// swapped for the other user's.
const newSession = async (
  owner: 0 | 1,
  foreign: 'none' | 'account' | 'agent' | 'project' = 'none',
): Promise<string> => {
  const other = owner === 0 ? 1 : 0;
  const pick = (kind: 'account' | 'agent' | 'project'): number =>
    ({ account: fixture.accounts, agent: fixture.agents, project: fixture.projects })[kind][
      foreign === kind ? other : owner
    ] ?? 0;
  const id = crypto.randomUUID();
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "createdAt", "updatedAt")
     VALUES ('${id}', ${pick('account')}, ${fixture.users[owner]}, ${pick('agent')}, ${pick('project')}, now(), now())`,
  );
  return id;
};

describe('migration 17 on a database with sessions', () => {
  // Bug caught: the migration rewriting or dropping sessions that predate it, losing their
  // transcripts, or giving them owners they never had.
  test('keeps every existing session, with its transcript, and leaves the new columns null', async () => {
    const before = await rows(
      `SELECT "id", "accountId", "title", "contextTokens", "userId", "agentId", "projectId"
       FROM "sessions" ORDER BY "title"`,
    );
    expect(before).toEqual(
      [0, 1].map((i) => ({
        id: fixture.sessions[i],
        accountId: fixture.accounts[i],
        title: `old ${i}`,
        contextTokens: 1200,
        userId: null,
        agentId: null,
        projectId: null,
      })),
    );
    expect(await rows(`SELECT "sessionId" FROM "sessionMessages"`)).toEqual([
      { sessionId: fixture.sessions[0] },
    ]);
  });

  // Bug caught: a composite key missing userId, which would let one user's session run on, use or
  // be filed under another user's account, agent or project.
  test.each([
    ['account', 'sessions_account_user_fkey'],
    ['agent', 'sessions_agent_fkey'],
    ['project', 'sessions_project_fkey'],
  ] as const)("refuses a session that uses another user's %s", async (foreign, constraint) => {
    await expect(newSession(0, foreign)).rejects.toThrow(constraint);
    // the same session with everything its own user's is accepted
    expect(await newSession(0)).toBeString();
  });

  // Bug caught: deleting an agent or a project cascading to its sessions (history lost) or nulling
  // userId with it (the session orphaned from its owner).
  test.each([
    ['agent', 'agents', 'agentId'],
    ['project', 'projects', 'projectId'],
  ] as const)(
    'deleting the %s keeps the session and nulls only its column',
    async (_kind, table, column) => {
      const user = fixture.users[1];
      const agent = await insert(
        `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort", "createdAt", "updatedAt")
     VALUES (${user}, 'doomed', '', 'haiku', 'low', now(), now())`,
      );
      const project = await insert(
        `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES (${user}, 'doomed', '/w/d', now(), now())`,
      );
      const id = crypto.randomUUID();
      await rows(
        `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "createdAt", "updatedAt")
     VALUES ('${id}', ${fixture.accounts[1]}, ${user}, ${agent}, ${project}, now(), now())`,
      );
      await rows(`DELETE FROM "${table}" WHERE "id" = ${column === 'agentId' ? agent : project}`);
      const [session] = await rows(
        `SELECT "userId", "agentId", "projectId" FROM "sessions" WHERE "id" = '${id}'`,
      );
      expect(session).toEqual({
        userId: user,
        agentId: column === 'agentId' ? null : agent,
        projectId: column === 'projectId' ? null : project,
      });
    },
  );

  // Bug caught: a down migration that fails, or that drops sessions along with the columns, and an
  // up that cannot be applied again after it.
  test('rolls back without losing a session, and applies again', async () => {
    const count = Number((await rows(`SELECT count(*) AS n FROM "sessions"`))[0].n);
    await run(TARGET, 'down');
    expect(await sessionColumns()).not.toContain('userId');
    expect(Number((await rows(`SELECT count(*) AS n FROM "sessions"`))[0].n)).toBe(count);
    await run(TARGET, 'up');
    expect(await sessionColumns()).toEqual(
      expect.arrayContaining(['userId', 'agentId', 'projectId']),
    );
  });
});
