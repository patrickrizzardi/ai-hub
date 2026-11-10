import { Op } from 'sequelize';
import BoardPlan from '../../database/models/BoardPlan';
import Task from '../../database/models/Task';
import type { Decision, TaskStatus } from '../../../shared/validation/Board';
import { hubSettings } from '../settings/hubSettings';
import { publishPlan, tellFinished } from './plans';
import { applySideEffects, setStatus, taskConflict } from './write';
import type { PlanAnswered, Write } from './write';

/*
 * The owner's approval of a plan (migration 94). The owner approves a plan once, at the draft
 * review of its planning session (O14, S8, E8: planning/checkpoints.ts). The three planning commits
 * (rapid operational, strategic, experiment) run only after that review, so each writes its plan
 * approved (approveAtReview) and files no card for it.
 *
 * What stays is the hold on a plan that is not approved: no card of a plan that is pending or
 * rejected, or of a plan below one, moves into a working status (write.ts setStatus, holdingPlan),
 * whoever moves it. A plan that is not gated (approval null: every plan from before migration 94,
 * and every plan written any other way) holds nothing. Nothing in the hub puts a plan into pending
 * now; the plans that are pending are those a planning commit held on an "Approve plan" card before
 * the draft review became the approval, and the rest of this file resolves them.
 *
 * The owner answers that card as any card waiting on them (the Inbox, POST /tasks/:id/move), and
 * moves.ts takes the answer in inside that same write (answerPlan):
 *  - approved: the plan is released (approval approved) and the card closed done. Nothing else
 *    moves: the cards the commit queued can be accepted from now on, and the rest are queued by the
 *    hub as their dependencies reach the gate, as before.
 *  - rejected (with the owner's note): the plan is rejected and cancelled, every card on it that is
 *    not done or cancelled is cancelled by the hub with the note, and the approval card is closed
 *    done. The plan's after action review never starts (aar.ts startAar), since no work was done.
 *  - any other move of the card is refused (moves.ts), so the question cannot be withdrawn and the
 *    plan cannot be let go without a decision; it stays held until the owner approves or rejects.
 * Either answer wakes the planning session that filed the card with the decision and what it did to
 * the plan (sessions/boardWake.ts, hubMessage.ts boardAnswerMessage). An approved parent plan
 * approves nothing below it: each child plan is approved at its own draft review.
 */

// Writes `plan` approved: the owner approved its whole draft, and the commit that wrote it runs only
// after that. No card asks for it, so approvalTaskId stays null.
export const approveAtReview = async (write: Write, plan: BoardPlan): Promise<void> => {
  await plan.update(
    { approval: 'approved', version: plan.version + 1 },
    { transaction: write.transaction },
  );
};

// The plan the card asks the owner to approve, still pending, locked; null for any other card.
export const askedPlan = async (write: Write, taskId: number): Promise<BoardPlan | null> =>
  BoardPlan.findOne({
    where: { userId: write.userId, approvalTaskId: taskId, approval: 'pending' },
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });

// The owner may only approve or reject a plan's approval card: any other move is refused.
export const assertDecides = async (
  write: Write,
  task: Task,
  plan: BoardPlan,
  to: TaskStatus,
): Promise<void> => {
  if (to === 'inProgress') return;
  throw await taskConflict(
    write,
    task,
    `Card #${task.id} asks you to approve plan #${plan.id} "${plan.title}": approve it, or reject it with a note (which cancels the plan and its cards). It cannot be moved anywhere else while the plan waits on it`,
  );
};

// What the owner's decision does to the plan, for the wake of the session that asked.
export const planAnswered = (plan: BoardPlan, decision: Decision | undefined): PlanAnswered => ({
  id: plan.id,
  title: plan.title,
  outcome: decision === 'approved' ? 'released' : 'cancelled',
});

const closeCard = async (write: Write, task: Task, note: string): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const from = task.status;
  await setStatus(write, task, { to: 'done', actor: { kind: 'hub' }, note });
  await applySideEffects(write, task, from, gate);
};

// Cancels every card on the rejected plan that is not done or cancelled, as the hub, in id order.
const cancelCards = async (write: Write, plan: BoardPlan, note: string): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const cards = await Task.findAll({
    where: {
      userId: write.userId,
      planId: plan.id,
      status: { [Op.notIn]: ['done', 'cancelled'] },
    },
    order: [['id', 'ASC']],
    transaction: write.transaction,
    lock: write.transaction.LOCK.UPDATE,
  });
  for (const card of cards) {
    const from = card.status;
    await setStatus(write, card, { to: 'cancelled', actor: { kind: 'hub' }, note });
    await applySideEffects(write, card, from, gate);
  }
};

/*
 * Takes in the owner's decision on the plan's approval card (see the header), inside the write that
 * moved the card into inProgress with it; the plan is the locked one askedPlan found. The plan is
 * published, and a rejection told to the plan's finish listeners, once the write commits.
 */
export const answerPlan = async (
  write: Write,
  plan: BoardPlan,
  task: Task,
  answer: { decision: Decision | undefined; note: string },
): Promise<void> => {
  const from = plan.status;
  if (answer.decision === 'approved') {
    await plan.update(
      { approval: 'approved', version: plan.version + 1 },
      { transaction: write.transaction },
    );
    await closeCard(
      write,
      task,
      `Approved: plan #${plan.id} is released, and its cards can be accepted`,
    );
  } else {
    await plan.update(
      { approval: 'rejected', status: 'cancelled', version: plan.version + 1 },
      { transaction: write.transaction },
    );
    await cancelCards(write, plan, `Plan #${plan.id} was rejected by the owner: ${answer.note}`);
    await closeCard(write, task, `Rejected: plan #${plan.id} and its cards are cancelled`);
  }
  write.transaction.afterCommit(() => {
    publishPlan(write.userId, plan);
    tellFinished(write.userId, plan, from);
  });
};
