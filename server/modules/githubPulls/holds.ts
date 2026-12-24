import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { publishPullNumbers } from './publish';

export interface PullHold {
  headSha: string;
  reason: string;
  recordedAt: Date;
}

const changedNumbersOf = (rows: ReadonlyArray<{ number: number }>): Array<number> =>
  rows.map((row) => Number(row.number));

export const holdOfPull = async (
  userId: number,
  projectId: number,
  pull: { number: number; headSha: string },
): Promise<PullHold | null> => {
  const [hold] = await sequelize.query<PullHold>(
    `SELECT "headSha", "reason", "recordedAt" FROM "githubPullHolds"
      WHERE "userId" = $1 AND "projectId" = $2 AND "number" = $3 AND "headSha" = $4`,
    { bind: [userId, projectId, pull.number, pull.headSha], type: QueryTypes.SELECT },
  );
  return hold ?? null;
};

const upsertHolds = async (
  userId: number,
  projectId: number,
  holds: ReadonlyMap<number, PullHold>,
): Promise<Array<number>> =>
  changedNumbersOf(
    await sequelize.query<{ number: number }>(
      `INSERT INTO "githubPullHolds" ("projectId", "userId", "number", "headSha", "reason", "recordedAt")
       SELECT $1::bigint, $2::bigint, "held"."number", "held"."headSha", "held"."reason", "held"."recordedAt"
         FROM unnest($3::int[], $4::text[], $5::text[], $6::timestamptz[])
           AS "held"("number", "headSha", "reason", "recordedAt")
       ON CONFLICT ("projectId", "number") DO UPDATE SET "headSha" = EXCLUDED."headSha",
         "reason" = EXCLUDED."reason", "recordedAt" = EXCLUDED."recordedAt"
       WHERE ("githubPullHolds"."headSha", "githubPullHolds"."reason")
         IS DISTINCT FROM (EXCLUDED."headSha", EXCLUDED."reason")
       RETURNING "number"`,
      {
        bind: [
          projectId,
          userId,
          [...holds.keys()],
          [...holds.values()].map((hold) => hold.headSha),
          [...holds.values()].map((hold) => hold.reason),
          [...holds.values()].map((hold) => hold.recordedAt.toISOString()),
        ],
        type: QueryTypes.SELECT,
      },
    ),
  );

const deleteHoldsExcept = async (
  userId: number,
  projectId: number,
  keep: ReadonlyArray<number>,
): Promise<Array<number>> =>
  changedNumbersOf(
    await sequelize.query<{ number: number }>(
      `DELETE FROM "githubPullHolds"
        WHERE "userId" = $1 AND "projectId" = $2 AND NOT ("number" = ANY($3::int[]))
       RETURNING "number"`,
      { bind: [userId, projectId, [...keep]], type: QueryTypes.SELECT },
    ),
  );

export const replaceProjectHolds = async (
  userId: number,
  projectId: number,
  holds: ReadonlyMap<number, PullHold>,
): Promise<void> => {
  const changed = [
    ...(await upsertHolds(userId, projectId, holds)),
    ...(await deleteHoldsExcept(userId, projectId, [...holds.keys()])),
  ];
  await publishPullNumbers(userId, projectId, changed);
};

export const setPullHold = async (
  userId: number,
  projectId: number,
  prNumber: number,
  hold: PullHold | null,
): Promise<void> => {
  const changed =
    hold === null
      ? changedNumbersOf(
          await sequelize.query<{ number: number }>(
            `DELETE FROM "githubPullHolds"
              WHERE "userId" = $1 AND "projectId" = $2 AND "number" = $3 RETURNING "number"`,
            { bind: [userId, projectId, prNumber], type: QueryTypes.SELECT },
          ),
        )
      : await upsertHolds(userId, projectId, new Map([[prNumber, hold]]));
  await publishPullNumbers(userId, projectId, changed);
};
