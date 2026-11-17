import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Queries } from '../db';
import type { Step } from '../step';

/*
 * Migration 111 (hostCommands.accessUntil, accessLevel, accessAskedUntil; until and level in a stored
 * request's atRequest snapshots), over requests and log events from before it. High tier (migration;
 * the owner decides an approval on what these rows say): an access timed by a card or plan must never
 * come out as "no limit", a snapshot must be recovered from the grant the agent held when it asked and
 * not from one it holds now, and a command must never carry an event's columns.
 */

const fixture = {
  user: 0,
  agent: 0,
  agentWithoutGrants: 0,
  taskId: 0,
  requestId: 0,
  noAccessRequestId: 0,
  goneGrantRequestId: 0,
  eventId: 0,
  orphanHoursEventId: 0,
  orphanNoHoursEventId: 0,
};

const snapshot = (kind: string | null, expiresAt: string | null): unknown => ({ kind, expiresAt });

const requestOf = (agentId: number, effective: unknown, base: unknown): string =>
  JSON.stringify({
    name: 'SSH access for 2 hours',
    agentId,
    agentName: 'a',
    until: { kind: 'hours', hours: 2 },
    hours: 2,
    level: 'admin',
    atRequest: { effective, base },
    chatUntil: null,
  });

const insertRequest = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  agentId: number,
  proposed: string,
): Promise<number> =>
  db.id(
    `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "proposed", "reason")
     VALUES ($1, $2, 'sshAccess', 'create', $3, 'to read the logs')`,
    [fixture.user, agentId, proposed],
  );

const insertEvent = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  requestId: number | null,
  accessHours: number | null,
): Promise<number> =>
  db.id(
    `INSERT INTO "hostCommands" ("userId", "level", "status", "finishedAt", "eventKind", "requestId", "accessHours")
     VALUES ($1, 'admin', 'done', now(), 'requested', $2, $3)`,
    [fixture.user, requestId, accessHours],
  );

const refusal = async (
  queries: Queries,
  fields: Record<string, unknown>,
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
    columns: {
      'libraryChanges.proposed':
        'a stored SSH access request gains until and level in its atRequest snapshots',
    },
    constraints: {
      'hostCommands.hostCommands_event_shape':
        'redefined: a command carries none of the access columns an event has',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'shown-owner');
    fixture.agent = await newAgent(db, fixture.user);
    fixture.agentWithoutGrants = await newAgent(db, fixture.user, 'b');
    fixture.taskId = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'card')`, [
      fixture.user,
    ]);
    // held when the request was asked: a base of 5 hours at observe and, over it, a layer until a card
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "hours", "expiresAt", "createdAt")
       VALUES ($1, $2, 'base', 'observe', 'hours', 5, now() + interval '5 hours', now() - interval '2 days')`,
      [fixture.user, fixture.agent],
    );
    await db.rows(
      `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "taskId", "createdAt")
       VALUES ($1, $2, 'layer', 'admin', 'task', $3, now() - interval '1 day')`,
      [fixture.user, fixture.agent, fixture.taskId],
    );
    fixture.requestId = await insertRequest(
      db,
      fixture.agent,
      requestOf(
        fixture.agent,
        snapshot('layer', null),
        snapshot('base', new Date(Date.now() + 5 * 3_600_000).toISOString()),
      ),
    );
    fixture.noAccessRequestId = await insertRequest(
      db,
      fixture.agentWithoutGrants,
      requestOf(fixture.agentWithoutGrants, snapshot(null, null), snapshot(null, null)),
    );
    // the grant the snapshot saw is gone (the agent has none now)
    fixture.goneGrantRequestId = await insertRequest(
      db,
      fixture.agentWithoutGrants,
      requestOf(fixture.agentWithoutGrants, snapshot('base', null), snapshot('base', null)),
    );
    fixture.eventId = await insertEvent(db, fixture.requestId, 2);
    fixture.orphanHoursEventId = await insertEvent(db, null, 6);
    fixture.orphanNoHoursEventId = await insertEvent(db, null, null);
  },

  // Bug caught: a snapshot of a card-timed layer that comes out with no until (read as "no limit") or
  // with the base's; a snapshot recovered from a grant held now instead of when it was asked; a
  // snapshot of no access or of a grant that is gone that invents a time; an event that loses its
  // request's card or level, a log event of a deleted request that invents a card or no limit, or a
  // command that gains event columns.
  afterUp: async (db) => {
    const snapshots = async (id: number): Promise<unknown> =>
      (
        await db.one(
          `SELECT "proposed"->'atRequest' AS "atRequest" FROM "libraryChanges" WHERE "id" = $1`,
          [id],
        )
      )['atRequest'];
    expect(await snapshots(fixture.requestId)).toMatchObject({
      effective: {
        kind: 'layer',
        expiresAt: null,
        until: { kind: 'task', taskId: fixture.taskId },
        level: 'admin',
      },
      base: { kind: 'base', until: { kind: 'hours', hours: 5 }, level: 'observe' },
    });
    expect(await snapshots(fixture.noAccessRequestId)).toEqual({
      effective: { kind: null, expiresAt: null, until: null, level: null },
      base: { kind: null, expiresAt: null, until: null, level: null },
    });
    expect(await snapshots(fixture.goneGrantRequestId)).toEqual({
      effective: { kind: 'base', expiresAt: null, until: null, level: null },
      base: { kind: 'base', expiresAt: null, until: null, level: null },
    });

    const eventOf = async (id: number): Promise<unknown> =>
      db.one(
        `SELECT "accessUntil", "accessLevel", "accessAskedUntil", "accessHours" FROM "hostCommands" WHERE "id" = $1`,
        [id],
      );
    expect(await eventOf(fixture.eventId)).toEqual({
      accessUntil: { kind: 'hours', hours: 2 },
      accessLevel: 'admin',
      accessAskedUntil: null,
      accessHours: 2,
    });
    expect(await eventOf(fixture.orphanHoursEventId)).toEqual({
      accessUntil: { kind: 'hours', hours: 6 },
      accessLevel: null,
      accessAskedUntil: null,
      accessHours: 6,
    });
    expect(await eventOf(fixture.orphanNoHoursEventId)).toEqual({
      accessUntil: null,
      accessLevel: null,
      accessAskedUntil: null,
      accessHours: null,
    });
    await db.probe(async (queries) => {
      expect(
        await refusal(queries, { accessUntil: '{"kind":"none"}', accessLevel: 'observe' }),
      ).toBeNull();
      expect(
        await refusal(queries, {
          accessUntil: '{"kind":"hours","hours":2}',
          accessAskedUntil: '{"kind":"none"}',
        }),
      ).toBeNull();
      expect(await refusal(queries, { accessLevel: 'root' })).toBe(
        'hostCommands_accessLevel_check',
      );
      expect(await refusal(queries, { accessAskedUntil: '{"kind":"none"}' })).toBe(
        'hostCommands_accessAskedUntil_check',
      );
      // a command (a probe, not an event) takes none of the access columns
      expect(
        await queries.one(
          `INSERT INTO "hostCommands" ("userId", "level", "status", "command", "finishedAt")
           VALUES ($1, 'admin', 'done', 'uptime', now())
           RETURNING "accessUntil", "accessLevel", "accessAskedUntil"`,
          [fixture.user],
        ),
      ).toEqual({ accessUntil: null, accessLevel: null, accessAskedUntil: null });
      expect(
        await refusal(queries, {
          eventKind: null,
          command: 'uptime',
          accessUntil: '{"kind":"none"}',
        }),
      ).toBe('hostCommands_event_shape');
    });
  },

  // Bug caught: a rollback that leaves until or level in a stored snapshot (a request read back by the
  // older code has fields it does not know), or a column or constraint left behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "libraryChanges"
          WHERE "kind" = 'sshAccess'
            AND ("proposed"#>'{atRequest,effective}' ? 'until' OR "proposed"#>'{atRequest,base}' ? 'level')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'hostCommands'
            AND "column_name" IN ('accessUntil', 'accessLevel', 'accessAskedUntil')`,
      ),
    ).toBe(0);
  },
};

export default step;
