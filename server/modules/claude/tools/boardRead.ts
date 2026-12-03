import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { taskStatuses } from '../../../../shared/validation/Board';
import type { BoardPlanPageView, BoardPlanView } from '../../../../shared/validation/Board';
import type { AgentBoard, AgentTaskDetail } from '../../board/agentReads';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';
import { cardHeader, cardLine, claimLines, refText, statusLegend } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * read_board and read_task: the task board as the calling agent sees it (board/visibility.ts), read
 * only. A card the agent does not see answers "Card not found", the same as a missing one.
 * read_plan: one plan whole, the page the owner's Plan page reads (board/agentReads.ts readPlanAs),
 * for a plan in a project attached to the agent (by hand or through its org group); any other plan answers "Plan not found".
 * A verifier session (board/verify.ts) reads the card it was launched for, and that one only; the
 * session itself is served read_task for that (sessions/hubGrant.ts verifierSessionGranted).
 * Granted by attaching each to the agent (shared/validation/Claude.ts attachedHubTools); read_plan,
 * unlike the other two, is never granted by the agent's board settings.
 */

export const READ_BOARD_DESCRIPTION =
  'List the task board cards you can see, with their status, agent, plan, dependencies and version, and what each status shown means. You see the cards assigned to you or to agents you lead, the cards yours wait on, the cards you created and the cards in a status you hold a grant on; with boardScope all, or when the owner made you a board admin, every card. Each plan is listed with its id, status and version and, for a plan a planning session committed, whether the owner approved it (a planning commit writes the plan approved, since the owner approved the whole draft before it ran): a plan awaiting approval, which only a plan held before that change can be, (with its approval card) starts none of its cards, or those of any plan below it, until the owner approves; a rejected plan is cancelled with its cards. Plans are listed whichever cards you see, in the project filter; cancelled plans are left out and only counted (read_cancelled_plans lists them), except that with planId the plan is listed whatever its status. Filter by projectId (or "none" for cards with no project), planId or status. Without a status filter, done and cancelled cards are only counted. Read-only: it changes nothing.';

export const READ_TASK_DESCRIPTION =
  'Read one task board card whole: its fields, the cards it waits on with their statuses, its checklist with stepIds, the claims a worker finished it with (on a spike, its findings beside its prediction), its notes and its history. A card you cannot see (read_board says which; a board admin sees every card) answers Card not found. A verifier session sees the one card it was launched to verify, with its claims and history, and no other. Use the version it shows when you edit the notes with update_task. Read-only: it changes nothing.';

export const READ_PLAN_DESCRIPTION = `Read one plan whole, as the owner's Plan page shows it: its title, status (one of ${taskStatuses.join(', ')}), project, level, style, rigor, parent plan and superseded plan, version, the intent and the planner's reading of it, its measures, the style's own fields, its full body, and its after action review when one was submitted. You may read a plan only when it is in a project attached to you (the owner attaches projects to you on your agent page, or links them to the org group your seat is in); a plan in another project, a plan that does not exist and a plan that is not the owner's all answer Plan not found, so the answer never says which. read_board lists the plans with their ids. Read-only: it changes nothing and cannot edit a plan; plans are written by the owner, and an agent starts one with plan_start.`;

const boardInput = {
  projectId: z
    .union([z.number().int().positive(), z.literal('none')])
    .optional()
    .describe('Only cards of this project; "none" for cards with no project'),
  planId: z.number().int().positive().optional().describe('Only cards of this plan'),
  status: z.enum(taskStatuses).optional().describe('Only cards in this status'),
};

const taskInput = {
  id: z.number().int().positive().describe('The card number'),
};

// A plan's approval, when the owner has a say in it: held plans start no card.
const approvalText = (plan: BoardPlanView): string => {
  if (plan.approval === 'pending') {
    return `, awaiting the owner's approval${plan.approvalTaskId === null ? '' : ` on card #${plan.approvalTaskId}`}: none of its cards can start yet`;
  }
  if (plan.approval === 'rejected') return ', rejected by the owner';
  return plan.approval === 'approved' ? ', approved by the owner' : '';
};

const planInput = {
  id: z
    .number()
    .int()
    .positive()
    .describe('The plan number, as read_board lists it; a plan outside your projects is not found'),
};

const boardText = (board: AgentBoard): string => {
  const statusOf = new Map(board.tasks.map((task) => [task.id, task.status]));
  return [
    board.tasks.length === 0
      ? 'No cards match.'
      : `Cards (${board.tasks.length}):\n${board.tasks.map((task) => cardLine(task, statusOf)).join('\n')}`,
    ...(board.closed === 0
      ? []
      : [`${board.closed} done or cancelled cards not listed; ask with status done or cancelled.`]),
    ...(board.plans.length === 0
      ? []
      : [
          'Plans:',
          ...board.plans.map(
            (plan) =>
              `- plan ${plan.id} "${escapePromptText(plan.title)}" (${plan.status}${approvalText(plan)}), version ${plan.version}, project ${plan.projectId}`,
          ),
        ]),
    ...(board.cancelledPlans === 0
      ? []
      : [
          `${board.cancelledPlans} cancelled plans not listed; read_cancelled_plans lists them, and read_board with a planId shows one.`,
        ]),
    '',
    'Lead sequence: create the card assigned to the worker, move it to queued, watch it (or rely on the default watch), then dispatch the worker naming the card number. A backlog card cannot be accepted.',
    '',
    statusLegend([...new Set(board.tasks.map((task) => task.status))], board.granted),
  ].join('\n');
};

const detailText = ({ task, dependencies, todos, history }: AgentTaskDetail): string =>
  [
    ...cardHeader(task),
    `Waits on: ${dependencies.length === 0 ? 'nothing' : dependencies.map((dep) => `${refText(dep)}${dep.title === null ? '' : ` "${escapePromptText(dep.title)}"`}`).join(', ')}`,
    '',
    'Checklist:',
    ...(todos.length === 0
      ? ['- none']
      : todos.map(
          (todo) =>
            `- [${todo.done ? 'x' : ' '}] ${escapePromptText(todo.text)} (stepId ${todo.id})`,
        )),
    '',
    ...claimLines(task),
    'History:',
    ...history.map(
      (event) =>
        `- ${event.at} ${event.fromStatus === null ? 'created as' : `${event.fromStatus} to`} ${event.toStatus} by ${event.actorName === null ? event.actorKind : escapePromptText(event.actorName)}${event.note === null ? '' : `: ${neutralizePromptTags(event.note)}`}`,
    ),
    '',
    'Notes:',
    task.notes === '' ? '(empty)' : neutralizePromptTags(task.notes),
  ].join('\n');

const planLine = (label: string, value: string | number | null): string =>
  `${label}: ${value ?? 'none'}`;

const planText = (plan: BoardPlanPageView): string =>
  [
    `Plan ${plan.id} "${escapePromptText(plan.title)}"`,
    planLine('Status', plan.status),
    planLine('Version', plan.version),
    planLine('Project', plan.projectId),
    `${planLine('Level', plan.level)}   ${planLine('Style', plan.style)}   ${planLine('Rigor', plan.rigor)}`,
    `${planLine('Parent plan', plan.parentPlanId)}   ${planLine('Supersedes plan', plan.supersedesPlanId)}`,
    `Created: ${plan.createdAt}   Updated: ${plan.updatedAt}`,
    ...(plan.intentSource === null
      ? []
      : [`Intent source: ${escapePromptText(plan.intentSource)}`]),
    ...(plan.intentReading === null
      ? []
      : [
          `Planner's reading of the intent: ${neutralizePromptTags(plan.intentReading.reading)}`,
          ...(plan.intentReading.unsure.length === 0
            ? ['Unsure: nothing']
            : [
                'Unsure:',
                ...plan.intentReading.unsure.map(
                  (question) => `- ${neutralizePromptTags(question)}`,
                ),
              ]),
        ]),
    '',
    'Measures:',
    ...(plan.measures.length === 0
      ? ['- none']
      : plan.measures.map((measure) => `- ${measure.kind}: ${neutralizePromptTags(measure.text)}`)),
    ...(plan.styleFields === null
      ? []
      : ['', 'Style fields:', neutralizePromptTags(JSON.stringify(plan.styleFields, null, 2))]),
    '',
    'Body:',
    plan.body === '' ? '(empty)' : neutralizePromptTags(plan.body),
    ...(plan.aar === null
      ? []
      : ['', 'After action review:', neutralizePromptTags(JSON.stringify(plan.aar, null, 2))]),
  ].join('\n');

export const readBoardTool = (ops: HubOps): ReturnType<typeof tool<typeof boardInput>> =>
  tool(
    'read_board',
    READ_BOARD_DESCRIPTION,
    boardInput,
    async (filter) => {
      try {
        return toolText(boardText(await ops.boardRead(filter)));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const readTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof taskInput>> =>
  tool(
    'read_task',
    READ_TASK_DESCRIPTION,
    taskInput,
    async ({ id }) => {
      try {
        const detail = await ops.taskRead(id);
        return toolText(
          [detailText(detail), '', statusLegend([detail.task.status], detail.granted)].join('\n'),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const readPlanTool = (ops: HubOps): ReturnType<typeof tool<typeof planInput>> =>
  tool(
    'read_plan',
    READ_PLAN_DESCRIPTION,
    planInput,
    async ({ id }) => {
      try {
        return toolText(planText(await ops.planRead(id)));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
