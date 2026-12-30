import { Op } from 'sequelize';
import * as v from 'valibot';
import { loopTargets } from '../../../shared/planning/strategic';
import { NO_VERIFY_LENS } from '../../../shared/validation/Board';
import type { TaskStatus } from '../../../shared/validation/Board';
import { ExperimentRecordSchema } from '../../../shared/validation/PlanStyles';
import BoardPlan from '../../database/models/BoardPlan';
import PlanSession from '../../database/models/PlanSession';
import Task from '../../database/models/Task';
import { fileForOwner } from '../board/moves';
import { publishPlan, writePlan } from '../board/plans';
import { insertTask } from '../board/tasks';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';
import { delegateReach } from '../org/reach';
import { PlanningError } from './errors';
import type { PlanCaller } from './finish';
import { lockedRecord } from './lineage';
import { clipped } from '../clipText';

/*
 * plan_revise_parent (claude/tools/planning.ts): a test proved an answer of its strategic parent
 * wrong, and the leader on the round's decision card says which one and why. In one board write:
 *  - the card must be the decision card of an experiment plan (its record names it), not cancelled;
 *    the caller must be its assignee, a lead of its assignee, or, while it is unassigned, the agent
 *    that planned the round;
 *  - the parent's answer to the question (S1 to S7) is reopened: the parent's record keeps the old
 *    answer in `revisions` with the finding, lists the question in `reopened`, and its revision goes
 *    up by one, as does the plan row's version (board/plans.ts writePlan); its command and signal
 *    paragraph says what was reopened, by which plan and card. A question may be reopened again by
 *    another round; each reopening is its own entry. Nothing in the planning tool answers a reopened
 *    question again yet (board card #1352): the owner
 *    edits the plan, or a new strategic plan supersedes it;
 *  - every child plan of the parent that is neither done nor cancelled is flagged in its situation
 *    paragraph, and every open card on those plans in its notes, with the question, the finding and
 *    the plan that proved it: they were built on the old answer;
 *  - the owner is told on a card filed for them on the parent plan (board/moves.ts fileForOwner),
 *    the finding as its blocked reason.
 * Answers at once with what it changed; the owner's answer comes on that card.
 */

export const REVISE_CAPS = { finding: 4000 } as const;

export const ReviseParentSchema = v.strictObject({
  taskId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  questionKey: v.picklist([...loopTargets, 'S7']),
  finding: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(REVISE_CAPS.finding)),
});

export interface Revised {
  parentPlanId: number;
  revision: number;
  questionKey: string;
  flaggedPlans: Array<number>;
  flaggedCards: Array<number>;
  ownerCard: number;
}

const OPEN = { [Op.notIn]: ['done', 'cancelled'] as Array<TaskStatus> };

// Whether the caller may act on the decision card: its assignee, a lead of the assignee, or the
// round's planner while nobody is assigned.
const mayRevise = async (
  write: Write,
  caller: PlanCaller,
  card: Task,
  childPlanId: number,
): Promise<boolean> => {
  const assignee = card.assignedAgentId;
  if (assignee === caller.agentId) return true;
  if (assignee !== null) {
    return (await delegateReach(caller.userId, caller.agentId)).targets.some(
      (target) => target.agentId === assignee,
    );
  }
  const planner = await PlanSession.findOne({
    attributes: ['id'],
    where: { userId: caller.userId, agentId: caller.agentId, planId: childPlanId },
    transaction: write.transaction,
  });
  return planner !== null;
};

const flagLine = (key: string, finding: string, from: BoardPlan): string =>
  `**Flagged**: parent answer ${key} was reopened by plan #${from.id} "${from.title}": ${finding}. This was built on the old answer; check it against the parent before going on.`;

export const reviseParent = async (caller: PlanCaller, input: unknown): Promise<Revised> => {
  const { taskId, questionKey, finding } = v.parse(ReviseParentSchema, input);
  const plans: Array<BoardPlan> = [];
  const revised = await inBoardTransaction(caller.userId, async (write) => {
    const card = await Task.findOne({
      where: { id: taskId, userId: caller.userId },
      transaction: write.transaction,
      lock: write.transaction.LOCK.UPDATE,
    });
    const child =
      card?.planId === null || card === null
        ? null
        : await BoardPlan.findOne({
            where: { id: card.planId, userId: caller.userId },
            transaction: write.transaction,
          });
    const record = v.safeParse(ExperimentRecordSchema, child?.styleFields);
    if (
      card === null ||
      child === null ||
      !record.success ||
      record.output.cards.decision !== card.id
    ) {
      throw new PlanningError(
        `Card ${taskId} is not the decision card of an experiment round: only a round's decision card can reopen its parent`,
      );
    }
    if (card.status === 'cancelled') throw new PlanningError(`Card ${taskId} is cancelled`);
    if (!(await mayRevise(write, caller, card, child.id))) {
      throw new PlanningError(
        `Card ${taskId} is not yours: its assignee, a lead of its assignee, or the round's planner while it is unassigned reopens the parent`,
      );
    }
    const parent = await lockedRecord({ write }, record.output.parentPlanId);
    if (parent === null) {
      throw new PlanningError(`Plan ${record.output.parentPlanId}, the parent, is gone`);
    }
    const at = new Date().toISOString();
    const entry = { question: questionKey, finding, fromPlanId: child.id, fromTaskId: card.id, at };
    const revision = parent.record.revision + 1;
    const paragraphs = parent.plan.paragraphs ?? {};
    const { plan: parentWritten } = await writePlan(
      write.transaction,
      caller.userId,
      parent.plan.id,
      {
        fields: {
          style: 'strategic',
          styleFields: {
            ...parent.record,
            revision,
            reopened: [...parent.record.reopened, entry],
            revisions: [
              ...parent.record.revisions,
              {
                ...entry,
                revision: parent.record.revision,
                answer: parent.record.answers[questionKey] ?? null,
              },
            ],
          },
          paragraphs: {
            ...paragraphs,
            commandSignal: [
              paragraphs.commandSignal ?? '',
              `**Reopened** ${questionKey} (revision ${revision}) by plan #${child.id}, card #${card.id}: ${finding}`,
            ]
              .filter((part) => part !== '')
              .join('\n\n'),
          },
        },
      },
    );
    plans.push(parentWritten);
    const children = await BoardPlan.findAll({
      where: { userId: caller.userId, parentPlanId: parent.plan.id, status: OPEN },
      order: [['id', 'ASC']],
      transaction: write.transaction,
    });
    const flag = flagLine(questionKey, finding, child);
    for (const each of children) {
      const own = each.paragraphs ?? {};
      const { plan } = await writePlan(write.transaction, caller.userId, each.id, {
        fields: {
          paragraphs: {
            ...own,
            situation: [flag, own.situation ?? ''].filter(Boolean).join('\n\n'),
          },
        },
      });
      plans.push(plan);
    }
    const cards = await Task.findAll({
      where: {
        userId: caller.userId,
        planId: { [Op.in]: children.map((each) => each.id) },
        status: OPEN,
      },
      order: [['id', 'ASC']],
      transaction: write.transaction,
      lock: write.transaction.LOCK.UPDATE,
    });
    for (const each of cards) {
      await each.update(
        { notes: `${flag}\n\n${each.notes}`, version: each.version + 1 },
        { transaction: write.transaction },
      );
      write.changed.add(each.id);
    }
    const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
    const told = await insertTask(
      write,
      actor,
      {
        title: clipped(`Plan #${parent.plan.id}: ${questionKey} reopened by a test`),
        notes: [
          `The round of plan #${child.id} "${child.title}" found that plan #${parent.plan.id}'s answer to ${questionKey} is wrong, and reopened it (revision ${revision}). The old answer is kept in the plan's record. The plans and cards built on it are flagged.`,
          '',
          'Approve to acknowledge it; reject with a note to say the finding does not hold. Answering the question again is yours: edit the plan, or have a new strategic plan supersede it.',
        ].join('\n'),
        projectId: parent.plan.projectId,
        planId: parent.plan.id,
      },
      {
        verifyLenses: [NO_VERIFY_LENS],
        verifyNoneReason: 'An acknowledgement for the owner; nothing is built',
      },
    );
    await fileForOwner(write, actor, told, `${questionKey} reopened: ${finding}`);
    return {
      parentPlanId: parent.plan.id,
      revision,
      questionKey,
      flaggedPlans: children.map((each) => each.id),
      flaggedCards: cards.map((each) => each.id),
      ownerCard: told.id,
    };
  });
  for (const plan of plans) publishPlan(caller.userId, plan);
  return revised;
};
