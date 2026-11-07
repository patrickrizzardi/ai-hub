import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { AarKind } from '../../../shared/validation/Aar';
import type { PlanReviewRow } from '../../../shared/validation/PlanReview';

/*
 * GET /board/reviews: the plans the Lessons page lists (shared/validation/PlanReview.ts), each with
 * where its after action review stands, in one read. Finished means what aar.ts means by it: at
 * least one card, and every card done or cancelled. The stored review is read down to its kind, time
 * and agent; the answers stay on the plan's page.
 */

interface Row {
  id: number;
  projectId: number | null;
  title: string;
  version: number;
  cards: number;
  open: number;
  closedAt: Date | null;
  aarStartedAt: Date | null;
  aarKind: AarKind | null;
  aarSubmittedAt: string | null;
  aarAgentId: number | null;
}

export const findPlanReviews = async (userId: number): Promise<Array<PlanReviewRow>> => {
  const rows = await sequelize.query<Row>(
    `SELECT p."id", p."projectId", p."title", p."version", p."aarStartedAt",
            p."aar"->>'kind' AS "aarKind", p."aar"->>'submittedAt' AS "aarSubmittedAt",
            (p."aar"->>'submittedByAgentId')::int AS "aarAgentId",
            count(t."id")::int AS "cards",
            (count(t."id") FILTER (WHERE t."status" NOT IN ('done', 'cancelled')))::int AS "open",
            max(t."statusChangedAt") AS "closedAt"
       FROM "boardPlans" p
       LEFT JOIN "tasks" t ON t."planId" = p."id" AND t."userId" = p."userId"
      WHERE p."userId" = :userId
      GROUP BY p."id"
     HAVING (count(t."id") > 0
             AND count(t."id") FILTER (WHERE t."status" NOT IN ('done', 'cancelled')) = 0)
         OR p."aarStartedAt" IS NOT NULL
         OR p."aar" IS NOT NULL
         OR EXISTS (SELECT 1 FROM "lessonPlans" l
                     WHERE l."userId" = p."userId" AND l."planId" = p."id")
      ORDER BY p."id" DESC`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => {
    const finished = row.cards > 0 && row.open === 0;
    return {
      id: Number(row.id),
      projectId: row.projectId === null ? null : Number(row.projectId),
      title: row.title,
      version: row.version,
      finished,
      closedAt: finished && row.closedAt !== null ? new Date(row.closedAt).toISOString() : null,
      aarStartedAt: row.aarStartedAt === null ? null : new Date(row.aarStartedAt).toISOString(),
      aar:
        row.aarKind === null || row.aarSubmittedAt === null || row.aarAgentId === null
          ? null
          : {
              kind: row.aarKind,
              submittedAt: row.aarSubmittedAt,
              submittedByAgentId: row.aarAgentId,
            },
    };
  });
};
