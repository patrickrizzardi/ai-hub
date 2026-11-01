import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 17 (sessions gain userId, agentId and projectId), over two users' sessions written
 * before it, one with a transcript.
 */

const fixture = {
  users: [0, 0],
  accounts: [0, 0],
  agents: [0, 0],
  projects: [0, 0],
  sessions: ['', ''],
};
let sessionsBeforeDown = 0;

const newProject = async (db: Queries, userId: number, name: string): Promise<number> =>
  db.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [userId, name, `/w/${name}`],
  );

const sessionColumns = async (db: Queries): Promise<Array<unknown>> =>
  (
    await db.rows(
      `SELECT "column_name" FROM "information_schema"."columns" WHERE "table_name" = 'sessions' ORDER BY 1`,
    )
  ).map((row) => row['column_name']);

const countSessions = async (db: Queries): Promise<number> =>
  db.count(`SELECT count(*)::int AS "n" FROM "sessions"`);

// Inserts a session of user `owner` using that user's account, agent and project, with one of them
// swapped for the other user's; returns the constraint that refused it, or null.
const insertOwnedSession = async (
  q: Queries,
  owner: 0 | 1,
  foreign: 'none' | 'account' | 'agent' | 'project' = 'none',
): Promise<string | null> => {
  const other = owner === 0 ? 1 : 0;
  const pick = (kind: 'account' | 'agent' | 'project'): number =>
    ({ account: fixture.accounts, agent: fixture.agents, project: fixture.projects })[kind][
      foreign === kind ? other : owner
    ] ?? 0;
  return q.refusal(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, now(), now())`,
    [crypto.randomUUID(), pick('account'), fixture.users[owner], pick('agent'), pick('project')],
  );
};

const seed = async (db: Db): Promise<void> => {
  for (const i of [0, 1] as const) {
    const user = await newUser(db, `u${i}`);
    fixture.users[i] = user;
    fixture.accounts[i] = await newAccount(db, user);
    fixture.agents[i] = await newAgent(db, user, `a${i}`);
    fixture.projects[i] = await newProject(db, user, `p${i}-${crypto.randomUUID()}`);
    fixture.sessions[i] = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "sessions" ("id", "accountId", "title", "contextTokens", "contextWindow", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, 1200, 200000, now(), now())`,
      [fixture.sessions[i], fixture.accounts[i], `old ${i}`],
    );
  }
  await db.rows(
    `INSERT INTO "sessionMessages" ("sessionId", "type", "payload", "createdAt")
     VALUES ($1, 'user', '{"text":"hello"}', now())`,
    [fixture.sessions[0]],
  );
};

const afterUp = async (db: Db): Promise<void> => {
  // Bug caught: the migration rewriting or dropping sessions that predate it, losing their
  // transcripts, or giving them owners they never had.
  expect(
    await db.rows(
      `SELECT "id", "accountId", "title", "contextTokens", "userId", "agentId", "projectId"
       FROM "sessions" WHERE "id" = ANY($1) ORDER BY "title"`,
      [fixture.sessions],
    ),
  ).toEqual(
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
  expect(
    await db.rows(`SELECT "sessionId" FROM "sessionMessages" WHERE "sessionId" = ANY($1)`, [
      fixture.sessions,
    ]),
  ).toEqual([{ sessionId: fixture.sessions[0] }]);
  expect(await sessionColumns(db)).toEqual(
    expect.arrayContaining(['userId', 'agentId', 'projectId']),
  );

  // Bug caught: a composite key missing userId, which would let one user's session run on, use or
  // be filed under another user's account, agent or project.
  await db.probe(async (q) => {
    for (const [foreign, constraint] of [
      ['account', 'sessions_account_user_fkey'],
      ['agent', 'sessions_agent_fkey'],
      ['project', 'sessions_project_fkey'],
    ] as const) {
      expect(await insertOwnedSession(q, 0, foreign)).toBe(constraint);
    }
    // the same session with everything its own user's is accepted
    expect(await insertOwnedSession(q, 0)).toBeNull();
  });

  // Bug caught: deleting an agent or a project cascading to its sessions (history lost) or nulling
  // userId with it (the session orphaned from its owner).
  for (const [table, column] of [
    ['agents', 'agentId'],
    ['projects', 'projectId'],
  ] as const) {
    await db.probe(async (q) => {
      const user = fixture.users[1] ?? 0;
      const agent = await newAgent(q, user, 'doomed');
      const project = await newProject(q, user, `doomed-${crypto.randomUUID()}`);
      const id = crypto.randomUUID();
      await q.rows(
        `INSERT INTO "sessions" ("id", "accountId", "userId", "agentId", "projectId", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, now(), now())`,
        [id, fixture.accounts[1], user, agent, project],
      );
      await q.rows(`DELETE FROM "${table}" WHERE "id" = $1`, [
        column === 'agentId' ? agent : project,
      ]);
      expect(
        await q.one(`SELECT "userId", "agentId", "projectId" FROM "sessions" WHERE "id" = $1`, [
          id,
        ]),
      ).toEqual({
        userId: user,
        agentId: column === 'agentId' ? null : agent,
        projectId: column === 'projectId' ? null : project,
      });
    });
  }
};

const step: Step = {
  seed,
  afterUp,
  beforeDown: async (db) => {
    sessionsBeforeDown = await countSessions(db);
  },
  // Bug caught: a down migration that fails, or that drops sessions along with the columns.
  afterDown: async (db) => {
    expect(await sessionColumns(db)).not.toContain('userId');
    expect(await countSessions(db)).toBe(sessionsBeforeDown);
  },
};

export default step;
