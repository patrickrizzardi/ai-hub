import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';

export type RequiredChecksOutcome = 'set' | 'refused' | 'unconfirmed';

export interface RequiredChecksAttempt {
  branch: string;
  checkNames: Array<string>;
  outcome: RequiredChecksOutcome;
  detail: string;
}

export const lastAttempt = async (
  userId: number,
  projectId: number,
): Promise<RequiredChecksAttempt | null> => {
  const [row] = await sequelize.query<RequiredChecksAttempt>(
    `SELECT "branch", "checkNames", "outcome", "detail" FROM "projectRequiredChecks"
      WHERE "userId" = $1 AND "projectId" = $2`,
    { bind: [userId, projectId], type: QueryTypes.SELECT },
  );
  return row ?? null;
};

export const recordAttempt = async (
  userId: number,
  projectId: number,
  attempt: RequiredChecksAttempt,
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "projectRequiredChecks"
       ("userId", "projectId", "branch", "checkNames", "outcome", "detail")
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT ("projectId") DO UPDATE
       SET "branch" = EXCLUDED."branch", "checkNames" = EXCLUDED."checkNames",
           "outcome" = EXCLUDED."outcome", "detail" = EXCLUDED."detail", "attemptedAt" = now()`,
    {
      bind: [
        userId,
        projectId,
        attempt.branch,
        JSON.stringify(attempt.checkNames),
        attempt.outcome,
        attempt.detail,
      ],
      type: QueryTypes.INSERT,
    },
  );
};
