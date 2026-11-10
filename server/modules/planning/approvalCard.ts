import { Op } from 'sequelize';
import type { ParentFacts, StoredDecisionRule } from '../../../shared/planning/experiment';
import { capText } from '../../../shared/planning/strategic';
import type { LinePlan, StoredConstraints } from '../../../shared/planning/strategic';
import Agent from '../../database/models/Agent';
import type BoardPlan from '../../database/models/BoardPlan';
import Task from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import { fileForOwner } from '../board/moves';
import { holdPlan } from '../board/planApproval';
import { insertTask } from '../board/tasks';
import type { FinishContext } from './finish';
import type { ParentLine } from './parent';
import { clipped } from './steps';

/*
 * The card each gated planning commit (rapid.ts finishRapid, strategicCommit.ts, experimentCommit.ts)
 * files for the owner with the plan it wrote, and the plan held on it (board/planApproval.ts). Like
 * the session's other approval cards (sessions.ts fileApproval) it is created as the planning agent's
 * card, records the session that filed it (tasks.planSessionId), and is moved by the hub straight
 * into blocked on the owner (board/moves.ts fileForOwner), so it is in their Inbox and their answer
 * wakes that session. It sits on no plan (planId null): it is the owner's question about the plan,
 * not work of it, so it counts toward none of the plan's cards.
 *
 * The blocked reason is what the owner decides on, and the hub writes it from the committed plan,
 * never the agent: the plan's intent, then for an operational plan each card (its title, the agent
 * it is assigned to or who owns it while unassigned, whether it is queued or waits on other cards,
 * and who verifies it), for a strategic plan its spend cap, measures and lines of effort, and for an
 * experiment round its cost against the parent's cap. The planning session itself is committed as
 * before and does not wait: the plan exists, and only its cards' start is held.
 */

const NOTES = [
  'The hub filed this card when a planning session committed the plan in its title. The plan is held: none of its cards can start until you answer. The plan, as committed, is summed up in the blocked reason of this card, which the hub wrote from it; what you approve is that plan, whatever the title and these notes say.',
  '',
  'Approve it to release the plan: its cards can then be started. Reject it with a note to cancel the plan and every card on it; the note reaches the agent that planned it.',
].join('\n');

const bulleted = (items: ReadonlyArray<string>): string =>
  items.length === 0 ? 'none' : items.map((item) => `- ${item}`).join('\n');

const intentLine = (plan: BoardPlan, from?: string): string => {
  const intent = plan.paragraphs?.intent ?? '';
  const source = from ?? (plan.intentSource === 'quoted' ? 'your words' : 'approved by you');
  return intent === '' ? 'Intent: none recorded' : `Intent (${source}): ${intent}`;
};

const namesOf = async (
  userId: number,
  ids: ReadonlyArray<number>,
): Promise<Map<number, string>> => {
  if (ids.length === 0) return new Map();
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId, id: { [Op.in]: [...new Set(ids)] } },
  });
  return new Map(agents.map((agent) => [agent.id, agent.name]));
};

// One line per card the commit put on the plan, in the order it made them.
const cardLines = async (ctx: FinishContext, plan: BoardPlan): Promise<Array<string>> => {
  const { write, caller } = ctx;
  const cards = await Task.findAll({
    where: { userId: write.userId, planId: plan.id },
    order: [['id', 'ASC']],
    transaction: write.transaction,
  });
  const waits = await TaskDependency.findAll({
    where: { userId: write.userId, taskId: { [Op.in]: cards.map((card) => card.id) } },
    order: [['dependsOnId', 'ASC']],
    transaction: write.transaction,
  });
  const names = await namesOf(caller.userId, [
    caller.agentId,
    ...cards.flatMap((card) => (card.assignedAgentId === null ? [] : [card.assignedAgentId])),
  ]);
  const agent = (id: number): string => `${names.get(id) ?? 'agent'} (agent #${id})`;
  return cards.map((card) => {
    const who =
      card.assignedAgentId === null
        ? `unassigned, owned by the planner ${agent(caller.agentId)} until you or its lead assign it`
        : `assigned to ${agent(card.assignedAgentId)}`;
    const on = waits
      .filter((wait) => wait.taskId === card.id)
      .map((wait) => `#${wait.dependsOnId}`);
    const when = on.length === 0 ? 'starts first' : `waits on ${on.join(', ')}`;
    const verified =
      card.verifyLenses.length === 0
        ? 'verified by its leader'
        : `verified by the ${card.verifyLenses.join(', ')} lens`;
    return `#${card.id} ${card.title}: ${who}; ${when}; ${verified}`;
  });
};

// Files the plan's approval card with `reason` as its blocked reason, and holds the plan on it.
const fileFor = async (
  ctx: FinishContext,
  plan: BoardPlan,
  reason: ReadonlyArray<string>,
): Promise<number> => {
  const { write, caller, session } = ctx;
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const task = await insertTask(
    write,
    actor,
    { title: clipped(`Approve plan: ${plan.title}`), notes: NOTES, projectId: plan.projectId },
    { planSessionId: session.id },
  );
  await fileForOwner(write, actor, task, reason.join('\n'));
  await holdPlan(write, plan, task.id);
  return task.id;
};

const opening = (plan: BoardPlan, what: string): string =>
  `Approve or reject plan #${plan.id} "${plan.title}", ${what}. Nothing in it starts until you approve. Rejecting cancels the plan and every card on it, and your note goes back to the planner.`;

// The rapid commit's card: the plan's intent, end state and cards.
export const fileRapidApproval = async (
  ctx: FinishContext,
  plan: BoardPlan,
  endState: string,
): Promise<number> => {
  const cards = await cardLines(ctx, plan);
  return fileFor(ctx, plan, [
    opening(plan, 'a rapid operational plan'),
    '',
    intentLine(plan),
    `End state: ${endState}`,
    '',
    `Cards (${cards.length}):`,
    bulleted(cards),
  ]);
};

// The strategic commit's card: no cards, so the intent, the spend cap, the measures and the lines.
export const fileStrategicApproval = async (
  ctx: FinishContext,
  plan: BoardPlan,
  { cap, lines }: { cap: StoredConstraints['spendCap']; lines: ReadonlyArray<LinePlan> },
): Promise<number> => {
  const names = await namesOf(
    ctx.caller.userId,
    lines.map((line) => line.owner),
  );
  return fileFor(ctx, plan, [
    opening(
      plan,
      'a strategic plan with no cards of its own: approving it lets its lines of effort be planned, and each child plan comes back to you for its own approval',
    ),
    '',
    intentLine(plan),
    `Spend cap: ${capText(cap)}, ${cap.committed} committed before this plan`,
    '',
    'Measures:',
    bulleted(plan.measures.map((measure) => `${measure.kind}: ${measure.text}`)),
    '',
    'Lines of effort:',
    bulleted(
      lines.map(
        (line) =>
          `${line.key}: ${line.goal} (${line.childType}, owned by ${names.get(line.owner) ?? 'agent'} (agent #${line.owner})${line.after.length === 0 ? '' : `, after ${line.after.join(', ')}`})`,
      ),
    ),
  ]);
};

// The experiment commit's card: the round, its cost against the parent's cap, and its cards.
export const fileExperimentApproval = async (
  ctx: FinishContext,
  plan: BoardPlan,
  round: { parent: ParentLine; rule: StoredDecisionRule; facts: ParentFacts; learns: string },
): Promise<number> => {
  const { parent, rule, facts, learns } = round;
  const cards = await cardLines(ctx, plan);
  const after = Math.round((facts.committed + rule.cost.amount) * 100) / 100;
  return fileFor(ctx, plan, [
    opening(
      plan,
      `round ${rule.round} of line ${parent.line.key} of plan #${parent.plan.id} "${parent.plan.title}" (approving that plan approved no round)`,
    ),
    '',
    intentLine(plan, `carried from plan #${parent.plan.id}`),
    `This round learns: ${learns}`,
    `Cost: ${rule.cost.amount} ${rule.cost.currency} for this round. Plan #${parent.plan.id}'s spend cap is ${facts.cap.amount} ${facts.cap.currency ?? ''}, with ${facts.committed} committed before this round and ${after} with it.`,
    '',
    `Cards (${cards.length}):`,
    bulleted(cards),
  ]);
};
