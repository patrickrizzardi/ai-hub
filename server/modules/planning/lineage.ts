import * as v from 'valibot';
import { StrategicRecordSchema } from '../../../shared/validation/PlanStyles';
import type { StrategicRecord } from '../../../shared/validation/PlanStyles';
import BoardPlan from '../../database/models/BoardPlan';
import { PlanningError } from './errors';
import type { FinishContext, SessionWrite } from './finish';
import { openLine } from './parent';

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

export const notRapidLine = (
  parentPlanId: number,
  line: { key: string; childType: string },
): string =>
  `Line ${line.key} of plan ${parentPlanId} plans ${line.childType} children: plan_start with parentPlanId and lineKey opens it on its own questions, and a rapid plan belongs on a line whose child type is rapid`;

export const lineProblem = async (
  ctx: Pick<FinishContext, 'write' | 'caller'>,
  line: { parentPlanId: number; lineKey: string },
  { chosenAtMission }: { chosenAtMission: boolean },
): Promise<string | null> => {
  const found = await lockedRecord(ctx, line.parentPlanId);
  if (found === null) {
    return `Plan ${line.parentPlanId} is gone, or no longer a committed strategic plan: its line ${line.lineKey} takes no child plan`;
  }
  const entry = found.record.lines.find((each) => each.key === line.lineKey);
  if (entry === undefined) {
    return `Plan ${line.parentPlanId} has no line ${line.lineKey}; its lines are ${found.record.lines.map((each) => each.key).join(', ')}`;
  }
  if (!chosenAtMission) return null;
  if (entry.childType !== 'rapid') return notRapidLine(line.parentPlanId, entry);
  try {
    await openLine(ctx.caller, line.parentPlanId, line.lineKey);
    return null;
  } catch (error) {
    if (error instanceof PlanningError) return error.message;
    throw error;
  }
};
