import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

/* The proof comment the hub keeps on each pull request ("prProofComments", migration 158). */

export interface ProofCommentRow {
  commentId: number | null;
  bodyHash: string | null;
  failure: string | null;
}

export const storedProofComment = async (
  projectId: number,
  prNumber: number,
): Promise<ProofCommentRow | null> => {
  const rows = await sequelize.query<{
    commentId: string | null;
    bodyHash: string | null;
    failure: string | null;
  }>(
    `SELECT "commentId", "bodyHash", "failure" FROM "prProofComments"
      WHERE "projectId" = $1 AND "prNumber" = $2`,
    { bind: [projectId, prNumber], type: QueryTypes.SELECT },
  );
  const [row] = rows;
  if (row === undefined) return null;
  return {
    commentId: row.commentId === null ? null : Number(row.commentId),
    bodyHash: row.bodyHash,
    failure: row.failure,
  };
};

export const saveWritten = async (
  userId: number,
  projectId: number,
  prNumber: number,
  written: { commentId: number; bodyHash: string },
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "prProofComments" ("userId", "projectId", "prNumber", "commentId", "bodyHash")
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("projectId", "prNumber") DO UPDATE
       SET "commentId" = EXCLUDED."commentId", "bodyHash" = EXCLUDED."bodyHash",
           "failure" = NULL, "updatedAt" = now()`,
    { bind: [userId, projectId, prNumber, written.commentId, written.bodyHash] },
  );
};

// Keeps the comment id and hash of an earlier write: the comment on GitHub still says that.
export const saveFailure = async (
  userId: number,
  projectId: number,
  prNumber: number,
  failure: string,
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "prProofComments" ("userId", "projectId", "prNumber", "failure")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ("projectId", "prNumber") DO UPDATE
       SET "failure" = EXCLUDED."failure", "updatedAt" = now()`,
    { bind: [userId, projectId, prNumber, failure] },
  );
};
