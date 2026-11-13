import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 106 (SSH access requests: libraryChanges kind sshAccess, status withdrawn and inChat;
 * hostCommands access events; sshRequestOptOuts), over two users with an agent each, a pending
 * agent request from before it (no command is seeded: migration 105's step counts the log). High tier (migration; what an approval of a
 * request may write is decided by these rows): the constraints are what keep an access request a
 * create, a chat hold only on a pending request of its kind, an access event from passing for a
 * command, an event pointing at another user's request, and an opt-out under another user's agent.
 */

const fixture = { user: 0, other: 0, agent: 0, otherAgent: 0, request: 0 };

const SSH_REQUEST = JSON.stringify({
  name: 'SSH access for 4 hours',
  agentId: 0,
  agentName: 'a',
  hours: 4,
  atRequest: { effective: { kind: null, expiresAt: null }, base: { kind: null, expiresAt: null } },
  chatUntil: null,
});

const request = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    kind: 'sshAccess',
    operation: 'create',
    proposed: SSH_REQUEST,
    reason: 'to prune the build cache',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "libraryChanges" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const event = async (
  queries: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    level: 'admin',
    status: 'done',
    finishedAt: new Date(),
    eventKind: 'requested',
    ...fields,
  };
  const names = Object.keys(row);
  return queries.refusal(
    `INSERT INTO "hostCommands" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  declares: {
    constraints: {
      'libraryChanges.libraryChanges_kind_check': "widened to take 'sshAccess'",
      'libraryChanges.libraryChanges_status_check': "widened to take 'withdrawn'",
      'hostCommands.hostCommands_what_check':
        'redefined: an access event has neither a probe nor a command',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.otherAgent = await newAgent(db, fixture.other);
    fixture.request = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
       VALUES ($1, $2, 'rule', 'create', '{"name":"Style"}', 'why')`,
      [fixture.user, fixture.agent],
    );
  },

  // Bug caught: an existing request or logged command lost or changed; an access request that is an
  // update or a delete; a status outside the list (withdrawn without its decidedAt, or pending with
  // one); a chat hold on a decided request or a request of another kind; an access event that has a
  // command, an exit code, an output or a running status, or an unknown kind, or hours out of range,
  // or a request of another user; an opt-out for another user's agent, or a second for one agent.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "status", "inChat" FROM "libraryChanges" WHERE "id" = $1`, [
        fixture.request,
      ]),
    ).toEqual({ status: 'pending', inChat: false });

    await db.probe(async (queries) => {
      expect(await request(queries)).toBeNull();
      expect(await request(queries, { operation: 'update', targetId: 1, base: SSH_REQUEST })).toBe(
        'libraryChanges_sshAccess_create_only',
      );
      expect(
        await request(queries, { operation: 'delete', targetId: 1, base: SSH_REQUEST }),
      ).not.toBeNull();
      expect(await request(queries, { kind: 'sshHost' })).toBe('libraryChanges_kind_check');
      expect(await request(queries, { status: 'withdrawn', decidedAt: new Date() })).toBeNull();
      expect(await request(queries, { status: 'withdrawn' })).toBe('libraryChanges_decided_at');
      expect(await request(queries, { status: 'paused', decidedAt: new Date() })).toBe(
        'libraryChanges_status_check',
      );
      // waiting in a chat: only a pending request of its kind
      expect(await request(queries, { inChat: true })).toBeNull();
      expect(
        await request(queries, { inChat: true, status: 'rejected', decidedAt: new Date() }),
      ).toBe('libraryChanges_inChat_check');
      expect(
        await request(queries, { inChat: true, kind: 'rule', proposed: '{"name":"Style"}' }),
      ).toBe('libraryChanges_inChat_check');
    });

    await db.probe(async (queries) => {
      const requestId = await queries.id(
        `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
         VALUES ($1, 'sshAccess', 'create', $2, 'why')`,
        [fixture.user, SSH_REQUEST],
      );
      expect(await event(queries, { requestId, accessHours: 4, reason: 'asked' })).toBeNull();
      expect(await event(queries, { accessHours: null })).toBeNull();
      // a command keeps its probe or command and carries no event
      expect(
        await queries.one(
          `INSERT INTO "hostCommands" ("userId", "level", "status", "command")
           VALUES ($1, 'admin', 'running', 'uptime')
           RETURNING "eventKind", "requestId", "accessHours"`,
          [fixture.user],
        ),
      ).toEqual({ eventKind: null, requestId: null, accessHours: null });
      expect(await event(queries, { eventKind: 'granted' })).toBe('hostCommands_eventKind_check');
      expect(await event(queries, { accessHours: 0 })).toBe('hostCommands_accessHours_check');
      expect(await event(queries, { accessHours: 721 })).toBe('hostCommands_accessHours_check');
      // an event is done, with no command, probe, exit code or output
      expect(await event(queries, { command: 'uptime' })).toBe('hostCommands_event_shape');
      expect(await event(queries, { probe: 'disk' })).toBe('hostCommands_event_shape');
      expect(await event(queries, { exitCode: 0 })).toBe('hostCommands_event_shape');
      expect(await event(queries, { output: 'x' })).toBe('hostCommands_event_shape');
      expect(await event(queries, { status: 'running', finishedAt: null })).toBe(
        'hostCommands_event_shape',
      );
      // a command still needs its probe or command, and carries no event columns
      expect(
        await queries.refusal(
          `INSERT INTO "hostCommands" ("userId", "level", "status") VALUES ($1, 'admin', 'running')`,
          [fixture.user],
        ),
      ).toBe('hostCommands_what_check');
      expect(
        await queries.refusal(
          `INSERT INTO "hostCommands" ("userId", "level", "status", "command", "accessHours")
           VALUES ($1, 'admin', 'running', 'uptime', 4)`,
          [fixture.user],
        ),
      ).toBe('hostCommands_event_shape');
      // another user's request, or none
      expect(await event(queries, { requestId: fixture.request, userId: fixture.other })).toBe(
        'hostCommands_request_fkey',
      );
      // the log outlives the request
      await queries.rows(`DELETE FROM "libraryChanges" WHERE "id" = $1`, [requestId]);
      expect(
        await queries.count(
          `SELECT count(*)::int AS "n" FROM "hostCommands" WHERE "eventKind" = 'requested' AND "requestId" IS NULL AND "userId" = $1`,
          [fixture.user],
        ),
      ).toBe(2);
    });

    await db.probe(async (queries) => {
      const optOut = async (agentId: number, userId: number): Promise<string | null> =>
        queries.refusal(`INSERT INTO "sshRequestOptOuts" ("agentId", "userId") VALUES ($1, $2)`, [
          agentId,
          userId,
        ]);
      expect(await optOut(fixture.agent, fixture.user)).toBeNull();
      expect(await optOut(fixture.agent, fixture.user)).toBe('sshRequestOptOuts_pkey');
      expect(await optOut(fixture.otherAgent, fixture.user)).toBe('sshRequestOptOuts_agent_fkey');
      expect(await optOut(fixture.otherAgent, fixture.other)).toBeNull();
      await queries.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.agent]);
      expect(await queries.count('SELECT count(*)::int AS "n" FROM "sshRequestOptOuts"')).toBe(1);
      await queries.rows(`DELETE FROM "users" WHERE "id" = $1`, [fixture.other]);
      expect(await queries.count('SELECT count(*)::int AS "n" FROM "sshRequestOptOuts"')).toBe(0);
    });
  },

  // an event and a request of the new kind exist, which the old code cannot hold
  beforeDown: async (db) => {
    const requestId = await db.id(
      `INSERT INTO "libraryChanges" ("userId", "kind", "operation", "proposed", "reason")
       VALUES ($1, 'sshAccess', 'create', $2, 'why')`,
      [fixture.user, SSH_REQUEST],
    );
    await db.rows(
      `INSERT INTO "hostCommands" ("userId", "level", "status", "finishedAt", "eventKind", "requestId", "accessHours")
       VALUES ($1, 'admin', 'done', now(), 'requested', $2, 4)`,
      [fixture.user, requestId],
    );
  },

  // Bug caught: a rollback that keeps an event row (the old constraint would refuse it) or a request of
  // the new kind, that touches a request of another kind or the logged command, or that leaves a column,
  // the table or a constraint of the migration behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "id" = $1 AND "kind" = 'rule'`,
        [fixture.request],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges" WHERE "kind" = 'sshAccess'`,
      ),
    ).toBe(0);
    expect(await db.rows(`SELECT to_regclass('"sshRequestOptOuts"') AS "t"`)).toEqual([
      { t: null },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE ("table_name" = 'hostCommands' AND "column_name" IN ('eventKind', 'requestId', 'accessHours'))
             OR ("table_name" = 'libraryChanges' AND "column_name" = 'inChat')`,
      ),
    ).toBe(0);
  },
};

export default step;
