import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 50 (libraryChanges), over two users who each have an account, an agent, a session and
 * a rule. High tier also for the keys that keep one user's request off another user's agent,
 * session or request. Adds a table only, so it declares nothing.
 */

interface World {
  user: number;
  agent: number;
  session: string;
}

const fixture: { owner: World; stranger: World } = {
  owner: { user: 0, agent: 0, session: '' },
  stranger: { user: 0, agent: 0, session: '' },
};

const RULE = JSON.stringify({
  name: 'Style',
  description: 'How to write',
  content: 'Be briefer.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
});

const newWorld = async (q: Queries, name: string): Promise<World> => {
  const user = await newUser(q, name);
  const accountId = await newAccount(q, user);
  const agent = await newAgent(q, user, 'Writer');
  const session = await newSession(q, { accountId, userId: user });
  await q.rows(
    `INSERT INTO "rules" ("userId", "name", "description", "content", "trigger", "createdAt", "updatedAt")
     VALUES ($1, 'Style', 'How to write', 'Be brief.', '{"by":"ALWAYS"}', now(), now())`,
    [user],
  );
  return { user, agent, session };
};

// A request with these columns over a valid pending update of the owner's.
const columnsOf = (columns: Record<string, unknown>): Record<string, unknown> => ({
  userId: fixture.owner.user,
  proposerSessionId: fixture.owner.session,
  proposerAgentId: fixture.owner.agent,
  kind: 'rule',
  operation: 'update',
  targetId: 1,
  base: RULE,
  proposed: RULE,
  reason: 'shorter',
  ...columns,
});

const insertSql = (row: Record<string, unknown>): string => {
  const names = Object.keys(row);
  return `INSERT INTO "libraryChanges" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`;
};

const insert = async (q: Queries, columns: Record<string, unknown>): Promise<string | null> => {
  const row = columnsOf(columns);
  return q.refusal(insertSql(row), Object.values(row));
};

const insertId = async (q: Queries, columns: Record<string, unknown>): Promise<number> => {
  const row = columnsOf(columns);
  return q.id(insertSql(row), Object.values(row));
};

const tableExists = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT to_regclass('"libraryChanges"') IS NOT NULL AS "exists"`))['exists'];

const now = (): string => new Date().toISOString();

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
  },

  // Bug caught: a request under one user naming another user's agent, session or replacing request
  // (a key without userId); an update with no target or base, a create with a base, a decided row
  // without decidedAt or a pending one with it, a replaced row without the request that replaced it
  // or any other row with one, or a kind, operation or status outside its list let in.
  afterUp: async (db) => {
    await db.probe(async (q) => {
      const { stranger } = fixture;
      const newer = await insertId(q, {});
      const theirs = await insertId(q, {
        userId: stranger.user,
        proposerAgentId: stranger.agent,
        proposerSessionId: stranger.session,
      });
      const accepted = [
        await insert(q, { operation: 'create', targetId: null, base: null }),
        await insert(q, { status: 'approved', decidedAt: now(), proposerSessionId: null }),
        await insert(q, { status: 'replaced', decidedAt: now(), replacedById: newer }),
      ];
      expect(accepted).toEqual([null, null, null]);
      const refused = [
        await insert(q, { proposerAgentId: stranger.agent }),
        await insert(q, { proposerSessionId: stranger.session }),
        await insert(q, { status: 'replaced', decidedAt: now(), replacedById: theirs }),
        await insert(q, { targetId: null }),
        await insert(q, { base: null }),
        await insert(q, { operation: 'create', targetId: null }),
        await insert(q, { status: 'rejected' }),
        await insert(q, { decidedAt: now() }),
        await insert(q, { status: 'replaced', decidedAt: now() }),
        await insert(q, { status: 'rejected', decidedAt: now(), replacedById: newer }),
        await insert(q, { kind: 'role' }),
        await insert(q, { operation: 'delete' }),
        await insert(q, { status: 'applied', decidedAt: now() }),
      ];
      expect(refused).toEqual([
        'libraryChanges_agent_fkey',
        'libraryChanges_session_fkey',
        'libraryChanges_replaced_by_fkey',
        'libraryChanges_update_has_target',
        'libraryChanges_update_has_target',
        'libraryChanges_create_has_no_base',
        'libraryChanges_decided_at',
        'libraryChanges_decided_at',
        'libraryChanges_replaced_by',
        'libraryChanges_replaced_by',
        'libraryChanges_kind_check',
        'libraryChanges_operation_check',
        'libraryChanges_status_check',
      ]);
    });
  },

  // Bug caught: deleting the proposing agent or session deleting the request (the owner could no
  // longer decide it) instead of nulling its own column; deleting the user leaving its requests,
  // or failing on a request replaced by another of theirs.
  atLatest: async (db) => {
    await db.probe(async (q) => {
      const { owner } = fixture;
      const newer = await insertId(q, {});
      await insert(q, { status: 'replaced', decidedAt: now(), replacedById: newer });
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [owner.session]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [owner.agent]);
      expect(
        await q.rows(
          `SELECT "proposerAgentId", "proposerSessionId", "status" FROM "libraryChanges"
           WHERE "userId" = $1 ORDER BY "id"`,
          [owner.user],
        ),
      ).toEqual([
        { proposerAgentId: null, proposerSessionId: null, status: 'pending' },
        { proposerAgentId: null, proposerSessionId: null, status: 'replaced' },
      ]);
      await q.rows(`DELETE FROM "users" WHERE "id" = $1`, [owner.user]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "userId" = $1`, [
          owner.user,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table, or drops the agents, sessions or rules beside it.
  afterDown: async (db) => {
    expect(await tableExists(db)).toBe(false);
    const users = [fixture.owner.user, fixture.stranger.user];
    expect(
      await db.rows(
        `SELECT (SELECT count(*)::int FROM "agents" WHERE "userId" = ANY($1)) AS "agents",
                (SELECT count(*)::int FROM "sessions" WHERE "userId" = ANY($1)) AS "sessions",
                (SELECT count(*)::int FROM "rules" WHERE "userId" = ANY($1)) AS "rules"`,
        [users],
      ),
    ).toEqual([{ agents: 2, sessions: 2, rules: 2 }]);
  },
};

export default step;
