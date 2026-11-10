import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { taskStatuses } from '../../../../shared/validation/Board';
import type { BoardPlanView } from '../../../../shared/validation/Board';
import type { AgentBoard, AgentTaskDetail } from '../../board/agentReads';
import { cardHeader, cardLine, claimLines, refText, statusLegend } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * read_board and read_task: the task board as the calling agent sees it (board/visibility.ts), read
 * only. A card the agent does not see answers "Card not found", the same as a missing one.
 * Granted by attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const READ_BOARD_DESCRIPTION =
  'List the task board cards you can see, with their status, agent, plan, dependencies and version, and what each status shown means. You see the cards assigned to you or to agents you lead, the cards yours wait on, the cards you created and the cards in a status you hold a grant on; with boardScope all, every card. Each plan is listed with its status and, for a plan a planning session committed, whether the owner approved it: a plan awaiting approval (with its approval card) starts none of its cards, or those of any plan below it, until the owner approves; a rejected plan is cancelled with its cards. Filter by projectId (or "none" for cards with no project), planId or status. Without a status filter, done and cancelled cards are only counted. Read-only: it changes nothing.';

export const READ_TASK_DESCRIPTION =
  'Read one task board card whole: its fields, the cards it waits on with their statuses, its checklist with stepIds, the claims a worker finished it with (on a spike, its findings beside its prediction), its notes and its history. A card you cannot see (read_board says which) answers Card not found. Use the version it shows when you edit the notes with update_task. Read-only: it changes nothing.';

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
              `- plan ${plan.id} "${plan.title}" (${plan.status}${approvalText(plan)})${plan.projectId === null ? '' : `, project ${plan.projectId}`}`,
          ),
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
    `Waits on: ${dependencies.length === 0 ? 'nothing' : dependencies.map((dep) => `${refText(dep)}${dep.title === null ? '' : ` "${dep.title}"`}`).join(', ')}`,
    '',
    'Checklist:',
    ...(todos.length === 0
      ? ['- none']
      : todos.map((todo) => `- [${todo.done ? 'x' : ' '}] ${todo.text} (stepId ${todo.id})`)),
    '',
    ...claimLines(task),
    'History:',
    ...history.map(
      (event) =>
        `- ${event.at} ${event.fromStatus === null ? 'created as' : `${event.fromStatus} to`} ${event.toStatus} by ${event.actorName ?? event.actorKind}${event.note === null ? '' : `: ${event.note}`}`,
    ),
    '',
    'Notes:',
    task.notes === '' ? '(empty)' : task.notes,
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
