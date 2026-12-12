import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { publishChange } from '../library/changeRead';

export interface PendingMergeRequest {
  id: number;
  commit: string | null;
}

export const pendingMergeRequests = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<Array<PendingMergeRequest>> =>
  sequelize.query<PendingMergeRequest>(
    `SELECT "id", "proposed"->>'commit' AS "commit" FROM "libraryChanges"
      WHERE "userId" = $1 AND "kind" = 'git' AND "status" = 'pending'
        AND "proposed"->>'action' = 'prMerge'
        AND ("proposed"->>'projectId')::bigint = $2 AND ("proposed"->>'prNumber')::bigint = $3
      ORDER BY "id"`,
    { bind: [userId, projectId, prNumber], type: QueryTypes.SELECT },
  );

export const rejectedMergeCommits = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<Array<string>> => {
  const rows = await sequelize.query<{ commit: string | null }>(
    `SELECT DISTINCT "proposed"->>'commit' AS "commit" FROM "libraryChanges"
      WHERE "userId" = $1 AND "kind" = 'git' AND "status" = 'rejected'
        AND "proposed"->>'action' = 'prMerge'
        AND ("proposed"->>'projectId')::bigint = $2 AND ("proposed"->>'prNumber')::bigint = $3`,
    { bind: [userId, projectId, prNumber], type: QueryTypes.SELECT },
  );
  return rows.flatMap(({ commit }) => (commit === null ? [] : [commit]));
};

export const withdrawMergeRequests = async (
  userId: number,
  ids: ReadonlyArray<number>,
  why: string,
): Promise<void> => {
  if (ids.length === 0) return;
  await sequelize.query(
    `UPDATE "libraryChanges"
        SET "status" = 'withdrawn', "decidedAt" = now(), "decisionNote" = $3, "inChat" = false
      WHERE "userId" = $1 AND "id" = ANY($2::bigint[]) AND "status" = 'pending'`,
    { bind: [userId, [...ids], why], type: QueryTypes.UPDATE },
  );
  for (const id of ids) await publishChange(userId, id);
};

export const pendingMergePullNumbers = async (
  userId: number,
  projectId: number,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ prNumber: number }>(
    `SELECT DISTINCT ("proposed"->>'prNumber')::bigint AS "prNumber" FROM "libraryChanges"
      WHERE "userId" = $1 AND "kind" = 'git' AND "status" = 'pending'
        AND "proposed"->>'action' = 'prMerge'
        AND ("proposed"->>'projectId')::bigint = $2 AND "proposed"->>'prNumber' IS NOT NULL`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return rows.map(({ prNumber }) => Number(prNumber));
};
