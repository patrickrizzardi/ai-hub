import { QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type { TaskStatus } from '../../../shared/validation/Board';
import { serverObserveTools, serverTools } from '../../../shared/validation/Claude';
import type { ServerToolName } from '../../../shared/validation/Claude';
import {
  ServerGrantInputSchema,
  ServerGrantLevelPatchSchema,
} from '../../../shared/validation/ServerGrant';
import type {
  ServerGrantLevel,
  ServerGrantUntil,
  ServerGrantView,
} from '../../../shared/validation/ServerGrant';
import { LibraryError } from '../library/errors';
import { grantStateOf } from './grantState';
import { ownServer, sshSwitchOn } from './serverSeam';

/*
 * The user's server grants: which of their agents may use which of their servers, at what level and
 * for how long (shared/validation/ServerGrant.ts, migration 101). Only the user writes one, through
 * the REST routes (transport/http/serverGrants.ts), and only for their own agent and their own
 * server: anything else is the same 'notFound' as a missing one. No agent tool creates, changes or
 * revokes a grant.
 *
 * Whether a grant is active is worked out on every read from the row and its card or plan
 * (grantState.ts), never kept by a job. The tools an agent gets come from its active grants
 * (serverToolsFor, called by org/reach.ts grantedHubTools): any active grant gives server_list and
 * server_observe, an admin one adds server_run, and a user whose SSH switch is off gets none.
 * serverCall.ts checks the same facts again on each call.
 *
 * Granting again for an agent and server replaces the live grant in one transaction (the old row
 * is revoked, so the record stays); switching the level keeps the timer and returns the full row.
 */

interface GrantRow {
  id: number;
  agentId: number;
  serverId: number;
  level: ServerGrantLevel;
  until: ServerGrantUntil;
  expiresAt: Date | null;
  taskId: number | null;
  planId: number | null;
  createdAt: Date;
  revokedAt: Date | null;
  endedAt: Date | null;
  endedStatus: TaskStatus | null;
  taskStatus: TaskStatus | null;
  planStatus: TaskStatus | null;
}

const GRANT_COLUMNS = `"g"."id", "g"."agentId", "g"."serverId", "g"."level", "g"."until", "g"."expiresAt",
  "g"."taskId", "g"."planId", "g"."createdAt", "g"."revokedAt", "g"."endedAt", "g"."endedStatus",
  "t"."status" AS "taskStatus", "p"."status" AS "planStatus"`;

const GRANT_JOINS = `FROM "serverGrants" AS "g"
  LEFT JOIN "tasks" AS "t" ON "t"."id" = "g"."taskId" AND "t"."userId" = "g"."userId"
  LEFT JOIN "boardPlans" AS "p" ON "p"."id" = "g"."planId" AND "p"."userId" = "g"."userId"`;

// pg returns a bigint column as a string; the ids here are far below 2^53
const asRow = (row: GrantRow): GrantRow => ({
  ...row,
  id: Number(row.id),
  agentId: Number(row.agentId),
  serverId: Number(row.serverId),
  taskId: row.taskId === null ? null : Number(row.taskId),
  planId: row.planId === null ? null : Number(row.planId),
});

const viewOf = (row: GrantRow, now: Date): ServerGrantView => {
  const state = grantStateOf(row, now);
  return {
    id: row.id,
    agentId: row.agentId,
    serverId: row.serverId,
    level: row.level,
    until: row.until,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    taskId: row.taskId,
    planId: row.planId,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    status: state.status,
    tiedStatus: row.taskStatus ?? row.planStatus,
    inactiveReason: state.reason,
  };
};

const grantRows = async (
  where: string,
  replacements: Record<string, unknown>,
  transaction?: Transaction,
): Promise<Array<GrantRow>> =>
  (
    await sequelize.query<GrantRow>(
      `SELECT ${GRANT_COLUMNS} ${GRANT_JOINS} WHERE ${where} ORDER BY "g"."id"`,
      {
        replacements,
        type: QueryTypes.SELECT,
        ...(transaction === undefined ? {} : { transaction }),
      },
    )
  ).map(asRow);

const assertOwnAgent = async (userId: number, agentId: number): Promise<void> => {
  const [agent] = await sequelize.query(
    `SELECT 1 FROM "agents" WHERE "id" = :agentId AND "userId" = :userId`,
    { replacements: { agentId, userId }, type: QueryTypes.SELECT },
  );
  if (agent === undefined) throw new LibraryError('No such agent', 'notFound');
};

/*
 * Refuses the user's card or plan when it is done or cancelled, and answers 'notFound' for another
 * user's or a missing one. Run inside the grant's insert: FOR SHARE holds the row's status until the
 * insert commits, so a move into done or cancelled cannot land between this check and the insert,
 * where migration 101's trigger would find no grant to end.
 */
const assertTiedOpen = async (
  userId: number,
  tied: { kind: 'card' | 'plan'; id: number },
  transaction: Transaction,
): Promise<void> => {
  const [row] = await sequelize.query<{ status: TaskStatus }>(
    `SELECT "status" FROM ${tied.kind === 'card' ? '"tasks"' : '"boardPlans"'}
     WHERE "id" = :id AND "userId" = :userId FOR SHARE`,
    { replacements: { id: tied.id, userId }, type: QueryTypes.SELECT, transaction },
  );
  if (row === undefined) throw new LibraryError(`No such ${tied.kind}`, 'notFound');
  if (row.status === 'done' || row.status === 'cancelled') {
    throw new LibraryError(
      `The ${tied.kind} #${tied.id} is already ${row.status}, so a grant until it ends would never be active`,
      'conflict',
    );
  }
};

// The agent's grants that are not revoked, each with whether it is active now, oldest first.
export const listGrants = async (
  userId: number,
  agentId: number,
): Promise<Array<ServerGrantView>> => {
  await assertOwnAgent(userId, agentId);
  const now = new Date();
  return (
    await grantRows(
      `"g"."userId" = :userId AND "g"."agentId" = :agentId AND "g"."revokedAt" IS NULL`,
      {
        userId,
        agentId,
      },
    )
  ).map((row) => viewOf(row, now));
};

const oneGrant = async (userId: number, id: number): Promise<ServerGrantView> => {
  const [row] = await grantRows(`"g"."userId" = :userId AND "g"."id" = :id`, { userId, id });
  if (row === undefined) throw new LibraryError('No such grant', 'notFound');
  return viewOf(row, new Date());
};

/*
 * Gives the user's agent access to the user's server, replacing any live grant for the pair, and
 * answers the new grant whole. Refuses with 'notFound' an agent, server, card or plan that is not
 * the user's, and with 'conflict' a card or plan that is already done or cancelled (the grant would
 * be dead on arrival).
 */
export const createGrant = async (
  userId: number,
  agentId: number,
  body: unknown,
): Promise<ServerGrantView> => {
  const input = v.parse(ServerGrantInputSchema, body);
  await assertOwnAgent(userId, agentId);
  if (!(await ownServer(userId, input.serverId))) {
    throw new LibraryError('No such server', 'notFound');
  }
  let tied: { kind: 'card' | 'plan'; id: number } | null = null;
  if (input.until === 'card') tied = { kind: 'card', id: input.taskId };
  if (input.until === 'plan') tied = { kind: 'plan', id: input.planId };
  const expiresAt =
    input.until === 'hours' ? new Date(Date.now() + input.hours * 60 * 60 * 1000) : null;
  try {
    const id = await sequelize.transaction(async (transaction) => {
      if (tied !== null) await assertTiedOpen(userId, tied, transaction);
      await sequelize.query(
        `UPDATE "serverGrants" SET "revokedAt" = now()
         WHERE "userId" = :userId AND "agentId" = :agentId AND "serverId" = :serverId
           AND "revokedAt" IS NULL`,
        {
          replacements: { userId, agentId, serverId: input.serverId },
          type: QueryTypes.UPDATE,
          transaction,
        },
      );
      const [created] = await sequelize.query<{ id: string }>(
        `INSERT INTO "serverGrants" ("userId", "agentId", "serverId", "level", "until", "expiresAt", "taskId", "planId")
         VALUES (:userId, :agentId, :serverId, :level, :until, :expiresAt, :taskId, :planId)
         RETURNING "id"`,
        {
          replacements: {
            userId,
            agentId,
            serverId: input.serverId,
            level: input.level,
            until: input.until,
            expiresAt,
            taskId: input.until === 'card' ? input.taskId : null,
            planId: input.until === 'plan' ? input.planId : null,
          },
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      if (created === undefined) throw new Error('The grant insert returned no row');
      return Number(created.id);
    });
    return await oneGrant(userId, id);
  } catch (error) {
    // two grants for one pair at once: the other won the unique index
    if (error instanceof UniqueConstraintError) {
      throw new LibraryError(
        'The grant for this agent and server changed meanwhile; try again',
        'conflict',
      );
    }
    throw error;
  }
};

/*
 * Switches a grant between observe and admin, keeping its timer, and answers the full row. A grant
 * that is not active (revoked, expired, or its card or plan ended) is refused with 'conflict'
 * naming why, not changed: the switch would do nothing, and a success would tell the user it did.
 * Only another user's or a missing grant is 'notFound'.
 * The update and the check share one transaction, so a refused switch leaves the level as it was.
 */
export const setGrantLevel = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<ServerGrantView> => {
  const { level } = v.parse(ServerGrantLevelPatchSchema, body);
  return sequelize.transaction(async (transaction) => {
    const [updated] = await sequelize.query(
      `UPDATE "serverGrants" SET "level" = :level
       WHERE "id" = :id AND "userId" = :userId RETURNING "id"`,
      { replacements: { id, userId, level }, type: QueryTypes.SELECT, transaction },
    );
    if (updated === undefined) throw new LibraryError('No such grant', 'notFound');
    const [row] = await grantRows(
      `"g"."userId" = :userId AND "g"."id" = :id`,
      { userId, id },
      transaction,
    );
    if (row === undefined) throw new LibraryError('No such grant', 'notFound');
    const view = viewOf(row, new Date());
    if (view.status !== 'active') {
      throw new LibraryError(
        `The grant cannot be switched: ${view.inactiveReason ?? 'it is not active'}. Grant access again instead.`,
        'conflict',
      );
    }
    return view;
  });
};

// Revokes the user's grant (a revoked one stays as the record); answers the row, revoked.
export const revokeGrant = async (userId: number, id: number): Promise<ServerGrantView> => {
  await sequelize.query(
    `UPDATE "serverGrants" SET "revokedAt" = now()
     WHERE "id" = :id AND "userId" = :userId AND "revokedAt" IS NULL`,
    { replacements: { id, userId }, type: QueryTypes.UPDATE },
  );
  return oneGrant(userId, id);
};

// What a call needs of the agent's grants: every grant of the agent, revoked ones included, newest last.
export const grantsForCall = async (
  userId: number,
  agentId: number,
  serverId: number | null,
): Promise<Array<ServerGrantView>> => {
  const now = new Date();
  return (
    await grantRows(
      `"g"."userId" = :userId AND "g"."agentId" = :agentId${serverId === null ? '' : ' AND "g"."serverId" = :serverId'}`,
      { userId, agentId, serverId },
    )
  ).map((row) => viewOf(row, now));
};

/*
 * The server tools the agent's grants give right now, in serverTools order: none while the user's
 * SSH switch is off or no grant is active, server_list and server_observe for any active grant, and
 * server_run as well for an admin one. O(g) for the agent's g grants, one query.
 */
export const serverToolsFor = async (
  userId: number,
  agentId: number,
): Promise<Array<ServerToolName>> => {
  if (!(await sshSwitchOn(userId))) return [];
  const active = (await grantsForCall(userId, agentId, null)).filter(
    ({ status }) => status === 'active',
  );
  if (active.length === 0) return [];
  const granted: ReadonlyArray<ServerToolName> = active.some(({ level }) => level === 'admin')
    ? serverTools
    : serverObserveTools;
  return serverTools.filter((name) => granted.includes(name));
};
