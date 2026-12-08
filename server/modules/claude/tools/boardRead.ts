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
  'Read-only list of the task board cards you can see with status, agent, plan, dependencies and version, the plans, and what each status shown means. Without a status filter, done and cancelled cards are only counted. Plans are listed whichever cards you see, by the project filter; cancelled plans are only counted, except that with planId that plan is listed whatever its status.';

export const READ_TASK_DESCRIPTION =
  'Read-only: one task board card whole: its fields, the cards it waits on with their statuses, its checklist with stepIds, the claims a worker finished it with (on a spike, its findings beside its prediction), its notes and its history. update_task needs the version it shows to edit notes.';

export const READ_PLAN_DESCRIPTION = `Read-only: one plan whole, as the owner's Plan page shows it: title, status, project, level, style, rigor, parent plan and superseded plan, version, the intent and the planner's reading of it, measures, the style's own fields, the full body, and its after action review once submitted. edit_plan changes a plan. Only a plan in a project attached to you (by hand or through its org group) can be read; any other plan, or none, answers "Plan not found".`;

const boardInput = {
  projectId: z
    .union([z.number().int().positive(), z.literal('none')])
    .optional()
    .describe(
      'Only this project\'s cards and plans, as list_projects lists them; "none" for those with no project',
    ),
  planId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Only the cards of this plan, as listed under Plans'),
  status: z
    .enum(taskStatuses)
    .optional()
    .describe('Only cards in this status; done and cancelled are listed when asked for'),
};

const taskInput = {
  id: z.number().int().positive().describe('The card number, as read_board lists it'),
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
  id: z.number().int().positive().describe('The plan number, as read_board lists it'),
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
