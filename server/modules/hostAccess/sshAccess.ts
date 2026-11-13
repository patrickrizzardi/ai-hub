import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import { SshAccessPutSchema } from '../../../shared/validation/SshAccess';
import type {
  SshAccessKind,
  SshAccessState,
  SshAccessView,
} from '../../../shared/validation/SshAccess';
import { sshAccessHubTools } from '../../../shared/validation/Claude';
import type { SshAccessHubToolName } from '../../../shared/validation/Claude';
import { publishRowUpdated } from '../library/rowUpdated';
import { attempt, HostAccessError, parseInput } from './errors';
import type { HostAccessResult } from './errors';

/*
 * Per-agent SSH access (shared/validation/SshAccess.ts has the routes, the kinds and what a push
 * carries; migration 105 the table). A row is live while it is not revoked and its time has not
 * passed, judged by the database's clock on every read: nothing here relies on a timer. The agent's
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
  expiresAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

const COLUMNS = `"id", "agentId", "kind", "expiresAt", "createdAt", "revokedAt"`;
const LIVE = `"revokedAt" IS NULL AND ("expiresAt" IS NULL OR "expiresAt" > now())`;

const viewOf = (row: AccessRow): SshAccessView => ({
  id: Number(row.id),
  agentId: Number(row.agentId),
  kind: row.kind,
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
 * Grants the agent SSH access of this kind for `hours` (1 to 720; null for no limit): the new live
 * row, which ends the live one of the kind if there is one (a replace). The ended row is pushed
 * first, then the new one. `input` is SshAccessPutSchema's body, so a bad `hours` is 'invalid' naming
 * the field.
 */
export const replaceAccess = async (
  userId: number,
  agentId: number,
  kind: SshAccessKind,
  input: unknown,
): Promise<HostAccessResult<SshAccessView>> => {
  const parsed = parseInput(SshAccessPutSchema, input);
  if (!parsed.ok) return parsed;
  const { hours } = parsed.value;
  return attempt(async () => {
    await ownAgentOrThrow(userId, agentId);
    const { ended, created } = await sequelize.transaction(async (transaction) => {
      await lockAgent(agentId, transaction);
      // an unrevoked row that ran out of time ended at its time, not now
      const endedRows = await sequelize.query<AccessRow>(
        `UPDATE "sshAccess" SET "revokedAt" = LEAST(now(), COALESCE("expiresAt", now()))
          WHERE "userId" = $1 AND "agentId" = $2 AND "kind" = $3 AND "revokedAt" IS NULL
          RETURNING ${COLUMNS}`,
        { bind: [userId, agentId, kind], type: QueryTypes.SELECT, transaction },
      );
      const [row] = await sequelize.query<AccessRow>(
        `INSERT INTO "sshAccess" ("userId", "agentId", "kind", "expiresAt")
         VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + $4::int * interval '1 hour' END)
         RETURNING ${COLUMNS}`,
        { bind: [userId, agentId, kind, hours], type: QueryTypes.SELECT, transaction },
      );
      if (row === undefined) throw new Error('The insert of an SSH access row returned no row');
      return { ended: endedRows, created: row };
    });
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

// The hub tools the agent's SSH access gives: the ssh tool while the agent has effective access.
export const sshToolsFor = async (
  userId: number,
  agentId: number,
): Promise<Array<SshAccessHubToolName>> =>
  (await effectiveAccess(userId, agentId)) === null ? [] : [...sshAccessHubTools];
