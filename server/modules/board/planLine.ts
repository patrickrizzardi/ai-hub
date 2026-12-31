import * as v from 'valibot';
import type { Transaction } from 'sequelize';
import { StrategicRecordSchema } from '../../../shared/validation/PlanStyles';
import BoardPlan from '../../database/models/BoardPlan';
import { BoardError } from './errors';

export interface LineSlot {
  parentPlanId: number | null;
  lineKey: string | null;
}

export const sameSlot = (a: LineSlot, b: LineSlot): boolean =>
  a.parentPlanId === b.parentPlanId && a.lineKey === b.lineKey;

export const slotAfter = (
  input: { parentPlanId?: number | null | undefined; lineKey?: string | null | undefined },
  current: LineSlot | undefined,
): LineSlot => {
  const before = current ?? { parentPlanId: null, lineKey: null };
  const parentPlanId = input.parentPlanId === undefined ? before.parentPlanId : input.parentPlanId;
  if (input.lineKey !== undefined) return { parentPlanId, lineKey: input.lineKey };
  return {
    parentPlanId,
    lineKey: parentPlanId === before.parentPlanId ? before.lineKey : null,
  };
};

export const assertSlot = (
  slot: LineSlot,
  input: { lineKey?: string | null | undefined; noParentReason?: string | null | undefined },
): void => {
  if (slot.parentPlanId === null && input.lineKey !== undefined && input.lineKey !== null) {
    throw new BoardError(
      'lineKey names a line of the parent plan: send parentPlanId with it, in the same request',
      'invalid',
    );
  }
  if (
    slot.parentPlanId !== null &&
    input.noParentReason !== undefined &&
    input.noParentReason !== null
  ) {
    throw new BoardError(
      'noParentReason says why a plan has no parent: it goes with parentPlanId null',
      'invalid',
    );
  }
};

const lockedParent = async (
  userId: number,
  parentPlanId: number,
  transaction: Transaction,
): Promise<{
  plan: BoardPlan;
  lines: Array<{ key: string; childPlanIds: Array<number> }>;
} | null> => {
  const plan = await BoardPlan.findOne({
    where: { id: parentPlanId, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const record = v.safeParse(StrategicRecordSchema, plan?.styleFields);
  return plan === null || !record.success ? null : { plan, lines: record.output.lines };
};

export const moveOnLines = async (
  transaction: Transaction,
  userId: number,
  { planId, from, to }: { planId: number; from: LineSlot; to: LineSlot },
): Promise<Array<BoardPlan>> => {
  const leaves = from.parentPlanId !== null && from.lineKey !== null ? from : null;
  const joins = to.parentPlanId !== null && to.lineKey !== null ? to : null;
  const parentIds = [...new Set([leaves?.parentPlanId, joins?.parentPlanId])]
    .filter((id): id is number => id !== undefined && id !== null)
    .toSorted((a, b) => a - b);
  const written: Array<BoardPlan> = [];
  for (const parentId of parentIds) {
    const parent = await lockedParent(userId, parentId, transaction);
    if (parent === null) {
      if (parentId === joins?.parentPlanId) {
        throw new BoardError(
          `Plan ${parentId} is not a committed strategic plan: only a strategic plan's lines of effort have child plans`,
          'invalid',
        );
      }
      continue;
    }
    if (
      parentId === joins?.parentPlanId &&
      !parent.lines.some((line) => line.key === joins.lineKey)
    ) {
      throw new BoardError(
        `Plan ${parentId} has no line ${joins.lineKey}; its lines are ${parent.lines.map((line) => line.key).join(', ')}`,
        'invalid',
      );
    }
    const lines = parent.lines.map((line) => {
      const without = line.childPlanIds.filter((id) => id !== planId);
      const joined = parentId === joins?.parentPlanId && line.key === joins.lineKey;
      const left = parentId === leaves?.parentPlanId && line.key === leaves.lineKey;
      if (joined) return { ...line, childPlanIds: [...without, planId] };
      return left ? { ...line, childPlanIds: without } : line;
    });
    const rawLines = (parent.plan.styleFields?.['lines'] ?? []) as Array<Record<string, unknown>>;
    await parent.plan.update(
      {
        styleFields: {
          ...parent.plan.styleFields,
          lines: rawLines.map((raw, index) => ({
            ...raw,
            childPlanIds: lines[index]?.childPlanIds,
          })),
        },
        version: parent.plan.version + 1,
      },
      { transaction },
    );
    written.push(parent.plan);
  }
  return written;
};
