import * as v from 'valibot';
import { StrategicRecordSchema } from '../../../shared/validation/PlanStyles';
import type { StrategicRecord } from '../../../shared/validation/PlanStyles';
import BoardPlan from '../../database/models/BoardPlan';
import { writePlan } from '../board/plans';
import type { SessionWrite } from './finish';

/*
 * The parent's record of its children (boardPlans.styleFields.lines, shared/validation/
 * PlanStyles.ts): a child plan committed on a line is added to that line's childPlanIds, inside
 * the child's commit, with the parent's row locked (board/plans.ts writePlan), so two children
 * committing at once each find the other's link.
 */

// The parent's record, read with its row locked for the write that follows.
export const lockedRecord = async (
  ctx: Pick<SessionWrite, 'write'>,
  parentPlanId: number,
): Promise<{ plan: BoardPlan; record: StrategicRecord } | null> => {
  const plan = await BoardPlan.findOne({
    where: { id: parentPlanId, userId: ctx.write.userId },
    transaction: ctx.write.transaction,
    lock: ctx.write.transaction.LOCK.UPDATE,
  });
  const record = v.safeParse(StrategicRecordSchema, plan?.styleFields);
  return plan === null || !record.success ? null : { plan, record: record.output };
};

// Adds `childPlanId` to the parent's line; answers the parent as written, or null for a parent gone
// since the session opened (deleted, or no longer strategic), which is left as it is.
export const linkChild = async (
  ctx: Pick<SessionWrite, 'write'>,
  parentPlanId: number,
  lineKey: string,
  childPlanId: number,
): Promise<BoardPlan | null> => {
  const found = await lockedRecord(ctx, parentPlanId);
  if (found === null) return null;
  const lines = found.record.lines.map((line) =>
    line.key === lineKey && !line.childPlanIds.includes(childPlanId)
      ? { ...line, childPlanIds: [...line.childPlanIds, childPlanId] }
      : line,
  );
  const { plan } = await writePlan(ctx.write.transaction, ctx.write.userId, parentPlanId, {
    fields: { style: 'strategic', styleFields: { ...found.record, lines } },
  });
  return plan;
};
