import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import { SshAccessPutSchema } from '../../../shared/validation/SshAccess';
import type {
  SshAccessKind,
  SshAccessLevel,
  SshAccessState,
  SshAccessUntilKind,
  SshAccessView,
  SshUntil,
} from '../../../shared/validation/SshAccess';
import type { SshAccessStanding } from '../../../shared/validation/LibraryChange';
import { sshAdminHubTools, sshObserveHubTools } from '../../../shared/validation/Claude';
import type { SshAccessHubToolName } from '../../../shared/validation/Claude';
import { publishRowUpdated } from '../library/rowUpdated';
import { attempt, HostAccessError, parseInput } from './errors';
import type { HostAccessResult } from './errors';
import { findUntilTarget } from './sshUntilTarget';

/*
 * Per-agent SSH access (shared/validation/SshAccess.ts has the routes, the kinds and what a push
 * carries; migration 105 the table). A row is live while it is not revoked and its time has not
 * passed, judged by the database's clock on every read: nothing here relies on a timer. A row that
 * lasts until a board card or plan is done or cancelled (`until` task or plan, migration 109) is
 * ended by the database in the move itself (a trigger sets revokedAt), so it is never live again. The agent's
 * effective access is its live layer, else its live base, else none, and a row that ended (a revoke,
 * a replace, its time) is never changed again, so a layer that ends returns the agent to a base that
 * is still live, and a revoked base stays gone while a layer runs.
 *
 * Every function that answers a request takes the signed-in user's id and answers a HostAccessResult
 * (errors.ts): another user's agent is 'notFound', as one that does not exist. effectiveAccess and
 * sshToolsFor are read by code that already throws on a database error (org/reach.ts, the ssh tool
 * op), and so throw rather than answer a value.
 */

// A row as the database returns it: bigint columns arrive as text.
interface AccessRow {
  id: string;
  agentId: string;
  kind: SshAccessKind;
  level: SshAccessLevel;
  until: SshAccessUntilKind;
  hours: number | null;
  taskId: string | null;
  planId: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

const COLUMNS = `"id", "agentId", "kind", "level", "until", "hours", "taskId", "planId", "expiresAt", "createdAt", "revokedAt"`;

// The row's `until` as the API says it. The table's check keeps the pieces that go with each kind.
const untilOf = (row: AccessRow): SshUntil => {
  if (row.until === 'task') return { kind: 'task', taskId: Number(row.taskId) };
  if (row.until === 'plan') return { kind: 'plan', planId: Number(row.planId) };
  if (row.until === 'hours') return { kind: 'hours', hours: Number(row.hours) };
  return { kind: 'none' };
};
const LIVE = `"revokedAt" IS NULL AND ("expiresAt" IS NULL OR "expiresAt" > now())`;

const viewOf = (row: AccessRow): SshAccessView => ({
  id: Number(row.id),
  agentId: Number(row.agentId),
  kind: row.kind,
  level: row.level,
  until: untilOf(row),
  expiresAt: row.expiresAt === null ? null : row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
  revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
});

const noSuchAgent = (): HostAccessError => new HostAccessError('No such agent', 'notFound');

const noLiveAccess = (kind: SshAccessKind): HostAccessError =>
  new HostAccessError(`This agent has no live ${kind} SSH access`, 'notFound');

const publish = (userId: number, rows: ReadonlyArray<AccessRow>): void => {
  for (const row of rows) {
    publishRowUpdated(userId, { type: 'rowUpdated', kind: 'sshAccess', row: viewOf(row) });
  }
};

// One writer at a time per agent, so a replace and a revoke never interleave.
const lockAgent = async (agentId: number, transaction: Transaction): Promise<void> => {
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, {
    bind: [`ai-hub:sshAccess:${agentId}`],
    type: QueryTypes.SELECT,
    transaction,
  });
};

// The user's own agent, or the refusal that looks the same as one that does not exist.
const ownAgentOrThrow = async (userId: number, agentId: number): Promise<void> => {
  if ((await Agent.count({ where: { id: agentId, userId } })) === 0) throw noSuchAgent();
};

// The agent's live base and live layer. O(1) queries.
export const readAccess = async (
  userId: number,
  agentId: number,
): Promise<HostAccessResult<SshAccessState>> =>
  attempt(async () => {
    await ownAgentOrThrow(userId, agentId);
    const live = await sequelize.query<AccessRow>(
      `SELECT ${COLUMNS} FROM "sshAccess" WHERE "userId" = $1 AND "agentId" = $2 AND ${LIVE}`,
      { bind: [userId, agentId], type: QueryTypes.SELECT },
    );
    const ofKind = (kind: SshAccessKind): SshAccessView | null => {
      const row = live.find((candidate) => candidate.kind === kind);
      return row === undefined ? null : viewOf(row);
    };
    return { base: ofKind('base'), layer: ofKind('layer') };
  });

/*
 * Writes the agent's SSH access of this kind at `level` lasting `until` (hours, no limit, or a board
 * card or plan, which must be the user's own and still open: findUntilTarget) in
 * the caller's transaction: the new live row, which ends the live one of the kind if there is one (a
 * replace). A `level` left out keeps the level of the live row it replaces, and is refused ('invalid'
 * naming `level`) when there is none: a level is chosen once, when the access is first given. The agent must be the user's own (the table's key refuses another's). Nothing is pushed:
 * the caller pushes `ended` and `created` once its transaction has committed (publish). An unrevoked
 * row that ran out of time ended at its time, not now.
 */
const writeAccess = async (
  grant: {
    userId: number;
    agentId: number;
    kind: SshAccessKind;
    until: SshUntil;
    level: SshAccessLevel | undefined;
  },
  transaction: Transaction,
): Promise<{ ended: Array<AccessRow>; created: AccessRow }> => {
  const { userId, agentId, kind, until } = grant;
  await lockAgent(agentId, transaction);
  await findUntilTarget(userId, until, transaction);
  const ended = await sequelize.query<AccessRow & { wasLive: boolean }>(
    `UPDATE "sshAccess" SET "revokedAt" = LEAST(now(), COALESCE("expiresAt", now()))
      WHERE "userId" = $1 AND "agentId" = $2 AND "kind" = $3 AND "revokedAt" IS NULL
      RETURNING ${COLUMNS}, ("expiresAt" IS NULL OR "expiresAt" > now()) AS "wasLive"`,
    { bind: [userId, agentId, kind], type: QueryTypes.SELECT, transaction },
  );
  const level = grant.level ?? ended.find((row) => row.wasLive)?.level;
  if (level === undefined) {
    throw new HostAccessError('Invalid input', 'invalid', {
      issues: [
        {
          path: 'level',
          message: `Required when the agent has no live ${kind} SSH access: observe or admin`,
        },
      ],
    });
  }
  const [created] = await sequelize.query<AccessRow>(
    `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "level", "until", "hours", "taskId", "planId", "expiresAt")
     VALUES ($1, $2, $3, $4, $5, $6::int, $7, $8,
       CASE WHEN $6::int IS NULL THEN NULL ELSE now() + $6::int * interval '1 hour' END)
     RETURNING ${COLUMNS}`,
    {
      bind: [
        userId,
        agentId,
        kind,
        level,
        until.kind,
        until.kind === 'hours' ? until.hours : null,
        until.kind === 'task' ? until.taskId : null,
        until.kind === 'plan' ? until.planId : null,
      ],
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  if (created === undefined) throw new Error('The insert of an SSH access row returned no row');
  return { ended: ended.map(({ wasLive: _wasLive, ...row }) => row), created };
};

/*
 * An approved access request's layer: the agent's SSH access layer at `level` lasting `until`, in the
 * approval's transaction, replacing any live layer and keeping the base. Answers the new row's id;
 * pushLayer announces it after the commit. Throws on a database error (the approval rolls back).
 */
export const writeLayerIn = async (
  userId: number,
  agentId: number,
  layer: { until: SshUntil; level: SshAccessLevel },
  transaction: Transaction,
): Promise<number> =>
  Number((await writeAccess({ userId, agentId, kind: 'layer', ...layer }, transaction)).created.id);

/*
 * Announces the layer an approval wrote (its id), and first the layer it ended, if the agent had
 * one: the latest layer row of the agent before it, which is ended whenever there is one.
 */
export const pushLayer = async (userId: number, layerId: number): Promise<void> => {
  const [created] = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess" WHERE "id" = $1 AND "userId" = $2 AND "kind" = 'layer'`,
    { bind: [layerId, userId], type: QueryTypes.SELECT },
  );
  if (created === undefined) return;
  const [replaced] = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess"
      WHERE "userId" = $1 AND "agentId" = $2 AND "kind" = 'layer' AND "id" < $3 AND "revokedAt" IS NOT NULL
      ORDER BY "id" DESC LIMIT 1`,
    { bind: [userId, created.agentId, layerId], type: QueryTypes.SELECT },
  );
  publish(userId, replaced === undefined ? [created] : [replaced, created]);
};

/*
 * Grants the agent SSH access of this kind at a level lasting `until` (SshUntil): the
 * new live row, which ends the live one of the kind if there is one (a replace, which is also how a
 * level is flipped). The ended row is pushed first, then the new one. `input` is SshAccessPutSchema's
 * body, so a bad `until` or `level` is 'invalid' naming the field, a card or plan that is not the
 * user's own is 'notFound' and one that is done or cancelled 'conflict' (sshUntilTarget.ts); a level left out keeps the live
 * row's.
 */
export const replaceAccess = async (
  userId: number,
  agentId: number,
  kind: SshAccessKind,
  input: unknown,
): Promise<HostAccessResult<SshAccessView>> => {
  const parsed = parseInput(SshAccessPutSchema, input);
  if (!parsed.ok) return parsed;
  const { until, level } = parsed.value;
  return attempt(async () => {
    await ownAgentOrThrow(userId, agentId);
    const { ended, created } = await sequelize.transaction(async (transaction) =>
      writeAccess({ userId, agentId, kind, until, level }, transaction),
    );
    publish(userId, [...ended, created]);
    return viewOf(created);
  });
};

// Revokes the agent's live access of this kind and answers the revoked row; 'notFound' with none.
export const revokeAccess = async (
  userId: number,
  agentId: number,
  kind: SshAccessKind,
): Promise<HostAccessResult<SshAccessView>> =>
  attempt(async () => {
    await ownAgentOrThrow(userId, agentId);
    const revoked = await sequelize.transaction(async (transaction) => {
      await lockAgent(agentId, transaction);
      const [row] = await sequelize.query<AccessRow>(
        `UPDATE "sshAccess" SET "revokedAt" = now()
          WHERE "userId" = $1 AND "agentId" = $2 AND "kind" = $3 AND ${LIVE}
          RETURNING ${COLUMNS}`,
        { bind: [userId, agentId, kind], type: QueryTypes.SELECT, transaction },
      );
      return row;
    });
    if (revoked === undefined) throw noLiveAccess(kind);
    publish(userId, [revoked]);
    return viewOf(revoked);
  });

/*
 * The access the agent has this moment: the live layer, else the live base, else null. Read again
 * on every call of the ssh tool, so a revoke or a time that ran out stops it at once.
 */
export const effectiveAccess = async (
  userId: number,
  agentId: number,
): Promise<SshAccessView | null> => {
  const [row] = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess"
      WHERE "userId" = $1 AND "agentId" = $2 AND ${LIVE}
      ORDER BY ("kind" = 'layer') DESC
      LIMIT 1`,
    { bind: [userId, agentId], type: QueryTypes.SELECT },
  );
  return row === undefined ? null : viewOf(row);
};

/*
 * The agent's standing SSH access (LibraryChange.ts SshAccessStanding): what it has now, and the live
 * base under it, which it returns to when a layer ends. Read in `transaction` when one is given.
 * O(1) queries. Throws on a database error.
 */
export const standingOf = async (
  userId: number,
  agentId: number,
  transaction?: Transaction,
): Promise<SshAccessStanding> => {
  const live = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess" WHERE "userId" = $1 AND "agentId" = $2 AND ${LIVE}`,
    {
      bind: [userId, agentId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  const snapshotOf = (row: AccessRow | undefined): SshAccessStanding['base'] =>
    row === undefined
      ? { kind: null, expiresAt: null, until: null, level: null }
      : {
          kind: row.kind,
          expiresAt: row.expiresAt === null ? null : row.expiresAt.toISOString(),
          until: untilOf(row),
          level: row.level,
        };
  const base = live.find((row) => row.kind === 'base');
  return {
    effective: snapshotOf(live.find((row) => row.kind === 'layer') ?? base),
    base: snapshotOf(base),
  };
};

const toolsOfAccess = (access: SshAccessView | null): Array<SshAccessHubToolName> => {
  if (access === null) return [];
  return access.level === 'admin' ? [...sshAdminHubTools] : [...sshObserveHubTools];
};

/*
 * The hub tools the agent's SSH access gives: ssh_probe at observe, ssh_probe, ssh and ssh_fetch at admin, none
 * without effective access. The tool op checks the level again on every call (hubSsh.ts).
 */
export const sshToolsFor = async (
  userId: number,
  agentId: number,
): Promise<Array<SshAccessHubToolName>> => toolsOfAccess(await effectiveAccess(userId, agentId));

// What sshToolsFor answers for each of these agents, from one query.
export const sshToolsForAgents = async (
  userId: number,
  agentIds: Array<number>,
): Promise<Map<number, Array<SshAccessHubToolName>>> => {
  const rows = await sequelize.query<AccessRow>(
    `SELECT DISTINCT ON ("agentId") ${COLUMNS} FROM "sshAccess"
      WHERE "userId" = $1 AND "agentId" = ANY($2::bigint[]) AND ${LIVE}
      ORDER BY "agentId", ("kind" = 'layer') DESC`,
    { bind: [userId, agentIds], type: QueryTypes.SELECT },
  );
  const accessOf = new Map(rows.map((row) => [Number(row.agentId), viewOf(row)]));
  return new Map(
    agentIds.map((agentId) => [agentId, toolsOfAccess(accessOf.get(agentId) ?? null)]),
  );
};

// One of the user's own access rows by id, live or ended (the layer an approved request wrote), or
// null. Throws on a database error.
export const findAccessRow = async (userId: number, id: number): Promise<SshAccessView | null> => {
  const [row] = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [id, userId], type: QueryTypes.SELECT },
  );
  return row === undefined ? null : viewOf(row);
};

/*
 * Announces the grants the database ended with their card or plan (migration 109's triggers set
 * revokedAt in the move itself), after the move has committed: every ended row of that card or plan,
 * to the user's open clients. A row a client already holds as ended changes nothing there (a revoked
 * row empties a slot only when it is the row the slot holds). Throws on a database error.
 */
export const pushEndedWith = async (
  userId: number,
  target: { taskId: number } | { planId: number },
): Promise<void> => {
  const column = 'taskId' in target ? 'taskId' : 'planId';
  const id = 'taskId' in target ? target.taskId : target.planId;
  const rows = await sequelize.query<AccessRow>(
    `SELECT ${COLUMNS} FROM "sshAccess"
      WHERE "userId" = $1 AND "${column}" = $2 AND "revokedAt" IS NOT NULL
      ORDER BY "id"`,
    { bind: [userId, id], type: QueryTypes.SELECT },
  );
  publish(userId, rows);
};
