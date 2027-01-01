import { Op } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import * as v from 'valibot';
import { BoardPlanUpdateSchema } from '../../../shared/validation/Board';
import type { BoardPlanPageView, TaskStatus } from '../../../shared/validation/Board';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import PlanSession from '../../database/models/PlanSession';
import Task from '../../database/models/Task';
import { standingOn } from './aar';
import { BoardError } from './errors';
import { pageOf, publishPlan, tellFinished, updatePlan, writePlan } from './plans';
import type { PlanFields } from './plans';
import { loadRollups, rollupOf } from './planRollup';
import { pageOfPlan } from './views';

/*
 * What an agent changes on a plan (edit_plan, archive_plan, read_cancelled_plans; the tools are in
 * claude/tools/planEdit.ts). Archiving a plan is cancelling it: its status moves to cancelled, the
 * board's own word, and a cancelled plan drops out of read_board's plan list and the owner's plan
 * lists; read_cancelled_plans lists them.
 *
 * Who: the plan's leader (the agent of the latest planning session that made it, aar.ts leaderOf) or
 * an agent that leads that leader, as for the after action review. A plan no planning session filed
 * has no leader, and only the owner changes it (REST). Another user's plan is "Plan <id> not found".
 * Neither is allowed while a planning session on the plan is still open or waiting: that session
 * writes the plan when it commits, and plan_abandon ends it.
 *
 * An edit is the owner's PATCH (BoardPlanUpdateSchema, `version` and its 409 included) without
 * `status` (archive_plan and the board move it) and without the intent: intentSource and
 * intentMessageId are refused, and new paragraphs must carry the intent paragraph exactly as the
 * plan holds it, or leave it out when the plan has none. The intent is the owner's words; a wrong
 * one is fixed by cancelling the plan and planning again.
 *
 * A cancel locks the plan's cards, then the plan row (the order plan_abandon takes, so the two
 * cannot deadlock; a card written to the plan takes a key share on the row, which waits for the
 * lock), and refuses while any card on it is open, naming them. The reason is appended to the
 * command and signal paragraph as a CANCELLED_MARK line, or to the body when the plan has no
 * paragraphs, and the write goes through writePlan, so the version moves, the row is published and
 * the onPlanFinished listeners hear it.
 */

export const AGENT_PLAN_CAPS = { reason: 4000, listed: 100 } as const;

export const CANCELLED_MARK = '**Cancelled**';

const CLOSED: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

// The fields an agent may not send to edit_plan, with what moves them instead.
const NOT_EDITABLE: Record<string, string> = {
  status: 'status is moved by archive_plan (cancel) and the board, not edit_plan',
  intentSource: "the intent is the owner's and no agent changes it",
  intentMessageId: "the intent is the owner's and no agent changes it",
};

const assertMayChange = async (userId: number, agentId: number, planId: number): Promise<void> => {
  const standing = await standingOn(userId, agentId, planId);
  if (standing === 'noLeader') {
    throw new BoardError(
      `Plan ${planId} was not made by a planning session, so it has no leader: only the owner changes it`,
      'invalid',
    );
  }
  if (standing === 'outside') {
    throw new BoardError(
      `Plan ${planId} is changed only by its leader (the agent whose planning session made it) or an agent that leads its leader`,
      'invalid',
    );
  }
};

// Refuses while a planning session on the plan is open or waiting (see the header).
const assertNotPlanning = async (
  userId: number,
  planId: number,
  transaction?: Transaction,
): Promise<void> => {
  const open = await PlanSession.findOne({
    attributes: ['id'],
    where: { userId, planId, status: { [Op.in]: ['open', 'awaiting'] } },
    ...(transaction === undefined ? {} : { transaction }),
  });
  if (open !== null) {
    throw new BoardError(
      `Plan ${planId} is still being planned in planning session ${open.id}, which writes the plan when it commits: answer it with plan_answer, or end it with plan_abandon`,
      'invalid',
    );
  }
};

// The intent paragraph as the plan holds it must come through an edit of the paragraphs unchanged.
const keepsIntent =
  (fields: Pick<PlanFields, 'paragraphs'>) =>
  (locked: BoardPlan): void => {
    if (fields.paragraphs === undefined) return;
    const held = locked.paragraphs?.intent;
    const sent = fields.paragraphs === null ? undefined : fields.paragraphs.intent;
    if (held === sent) return;
    if (held === undefined) {
      throw new BoardError(
        `Plan ${locked.id} has no intent paragraph, and an agent cannot add one: leave intent out of paragraphs`,
        'invalid',
      );
    }
    throw new BoardError(
      `paragraphs must carry plan ${locked.id}'s intent paragraph exactly as it stands (read it from this plan's paragraphs): an agent cannot ${sent === undefined ? 'drop' : 'change'} the owner's intent. When the intent is wrong, cancel the plan with archive_plan and plan again with plan_start`,
      'invalid',
    );
  };

const placesLine =
  (fields: Pick<PlanFields, 'parentPlanId' | 'lineKey' | 'noParentReason'>) =>
  (locked: BoardPlan): void => {
    const parent = fields.parentPlanId;
    if (parent !== undefined && parent !== null && parent !== locked.parentPlanId) {
      if (fields.lineKey === undefined || fields.lineKey === null) {
        throw new BoardError(
          `A parent plan comes with the line of it this plan is planned on: send lineKey with parentPlanId ${parent} (a strategic plan's lines are in its styleFields, and read_board shows them)`,
          'invalid',
        );
      }
    }
    const detaches = parent === null && locked.parentPlanId !== null;
    if (detaches && locked.level === 'operational' && (fields.noParentReason ?? null) === null) {
      throw new BoardError(
        `Plan ${locked.id} is operational: detaching it from its parent needs noParentReason, one sentence on why it belongs under no strategic plan`,
        'invalid',
      );
    }
  };

export const editPlanAs = async (
  userId: number,
  agentId: number,
  planId: number,
  input: Record<string, unknown>,
): Promise<BoardPlanPageView> => {
  const refused = Object.keys(input).find((key) => key in NOT_EDITABLE);
  if (refused !== undefined) {
    throw new BoardError(`${refused} cannot be edited: ${NOT_EDITABLE[refused]}`, 'invalid');
  }
  const update = v.parse(BoardPlanUpdateSchema, input);
  await assertMayChange(userId, agentId, planId);
  await assertNotPlanning(userId, planId);
  const checks = [keepsIntent(update), placesLine(update)];
  return updatePlan(userId, planId, update, (locked) => {
    for (const check of checks) check(locked);
  });
};

const joined = (...parts: ReadonlyArray<string>): string =>
  parts.filter((part) => part.trim() !== '').join('\n\n');

export const cancelPlanAs = async (
  userId: number,
  agentId: number,
  planId: number,
  reason: string,
): Promise<BoardPlanPageView> => {
  const why = reason.trim();
  if (why === '' || why.length > AGENT_PLAN_CAPS.reason) {
    throw new BoardError(`reason must be 1 to ${AGENT_PLAN_CAPS.reason} characters`, 'invalid');
  }
  await assertMayChange(userId, agentId, planId);
  const agent = await Agent.findOne({ attributes: ['name'], where: { id: agentId, userId } });
  const mover = `agent ${agent?.name ?? '(deleted)'} #${agentId}`;
  const { plan, from } = await sequelize.transaction(async (transaction) => {
    await Task.findAll({
      attributes: ['id'],
      where: { userId, planId },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const locked = await BoardPlan.findOne({
      where: { id: planId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (locked === null) throw new BoardError('Plan not found', 'notFound');
    if (locked.status === 'cancelled') {
      throw new BoardError(`Plan ${planId} is cancelled already`, 'invalid');
    }
    await assertNotPlanning(userId, planId, transaction);
    const open = await Task.findAll({
      attributes: ['id'],
      where: { userId, planId, status: { [Op.notIn]: [...CLOSED] } },
      order: [['id', 'ASC']],
      transaction,
    });
    if (open.length > 0) {
      throw new BoardError(
        `Plan ${planId} still has open cards: ${open.map(({ id }) => `#${id}`).join(', ')}. Cancel or finish each with move_task first, then cancel the plan`,
        'invalid',
      );
    }
    const note = `${CANCELLED_MARK} by ${mover}: ${why}`;
    const fields: PlanFields =
      locked.paragraphs === null
        ? { status: 'cancelled', body: joined(locked.body, note) }
        : {
            status: 'cancelled',
            paragraphs: {
              ...locked.paragraphs,
              commandSignal: joined(locked.paragraphs.commandSignal ?? '', note),
            },
          };
    return writePlan(transaction, userId, planId, { fields, byHand: true });
  });
  await publishPlan(userId, plan);
  tellFinished(userId, plan, from, mover);
  return pageOf(plan);
};

// The last cancellation note on a plan (CANCELLED_MARK), without the mark; null when none.
export const cancelNoteOf = (plan: BoardPlanPageView): string | null => {
  const text = plan.paragraphs === null ? plan.body : (plan.paragraphs.commandSignal ?? '');
  const line = text
    .split('\n')
    .findLast((each) => each.startsWith(CANCELLED_MARK))
    ?.slice(CANCELLED_MARK.length)
    .trim();
  return line === undefined || line === '' ? null : line;
};

export interface CancelledPlans {
  plans: Array<BoardPlanPageView>;
  // how many more matched than were listed
  more: number;
}

// read_cancelled_plans: the user's cancelled plans, newest first, scoped as read_board scopes its
// plan list (the project filter only; plans are not hidden by card visibility).
export const readCancelledPlans = async (
  userId: number,
  filter: { projectId?: number | undefined },
): Promise<CancelledPlans> => {
  const where: WhereOptions = {
    userId,
    status: 'cancelled',
    ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
  };
  const [rows, count] = await Promise.all([
    BoardPlan.findAll({ where, order: [['id', 'DESC']], limit: AGENT_PLAN_CAPS.listed }),
    BoardPlan.count({ where }),
  ]);
  const rollups = await loadRollups(userId);
  return {
    plans: rows.map((row) => pageOfPlan(row, rollupOf(rollups, row.id))),
    more: Math.max(0, count - rows.length),
  };
};
