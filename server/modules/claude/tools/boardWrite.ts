import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { escapePromptText } from '../../notes/promptText';
import { cardHeader } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD } from '../../../../shared/ownerText';

/*
 * update_task and create_task: an agent's edits to the task board. update_task works
 * on the latest row, except that an edit of the notes carries the version the agent last read, so
 * neither it nor the owner overwrites the other's notes unseen (board/tasks.ts updateTaskAsAgent).
 * create_task always makes a backlog card; a plan is written only through the planning tools
 * (planning.ts). Granted by attaching each to the agent (shared/validation/Claude.ts
 * attachedHubTools).
 */

export const UPDATE_TASK_DESCRIPTION = `Edit a task board card you may change (your own, one you lead, one you created, or a status you hold a grant on; every card when the owner made you a board admin): title, notes, exitTest, links, dependsOn, assignedAgentId, projectId, planId, trigger, and its checklist; a field left out stays as it is. trigger, on a parked card only (null clears it): text; cardDone with the taskId of a card you see; date with at, an ISO time (a past time fires at once); or fileChange with path, a path, folder or glob in the project of the card, firing when a commit touching it lands on the main branch of that project workspace (the hub does not fetch). Fields other than notes apply to the card as it is now. Editing notes needs version, the one read_task showed; if the card changed since, nothing is saved and you get the current title, version and notes to merge from. Notes: ${OWNER_MARKDOWN} Checklist: a step is a piece of work to do, which you tick as soon as it is done; the owner watches the ticks to see work progress, and moving your card from inProgress to needsReview or done is refused while a step is unticked (tick it, or skip it with a reason in move_task skippedSteps). Decisions, logs and findings are not steps: put them in the card notes. addSteps appends steps, tickSteps sets done on steps by stepId, orderSteps lists stepIds to put first in that order. Changing planId is refused for a card whose plan, or a plan above it, awaits the approval of the owner or was rejected by them: only the owner moves a card off such a plan, and a card put onto one is held with it. An agent the owner made board admin may assign any card to any agent (or unassign it) and edit any card, its dependencies included; only the owner sets that, and it gives no move power. When the assignee of an inProgress card changes, the card goes back to queued in the same write (its history records it, and the sessions watching the card are woken as for any move, and the session that held it is always sent one message saying it lost the card, watching it or not, so it stops work and does not move it): the new assignee starts it with accept_task; a card in any other status keeps its status. Status changes are move_task.`;

export const CREATE_TASK_DESCRIPTION = `Add a card to the task board backlog and answer with it. Only title is required. Lead sequence: create the card assigned to the worker, move it to queued, watch it (or rely on the default watch), then dispatch the worker naming the card number. A backlog card cannot be accepted. You can read and edit a card you created. You may assign the card only to an agent you lead (one your delegate lines reach), or leave it unassigned; an agent the owner made board admin may assign it to any agent. It does not write a plan: plan_start opens the guided planning session that does, and planId here only puts the card under a plan that exists (read_board lists them); a card put under a plan that awaits the approval of the owner, or that they rejected, cannot be started until they approve it. Notes: ${OWNER_MARKDOWN}`;

const id = z.number().int().positive();

const TITLE = '1 to 300 characters';
const LINKS = 'Contract and schema paths or urls, up to 100, each 1 to 2000 characters';
const PROJECT = "One of the owner's projects (list_projects lists them)";

// Who a card may be assigned to (board/permission.ts assertMayAssign): the agents the caller leads,
// meaning those its delegate lines reach (view_org shows them). The owner may assign anyone, and so
// may an agent the owner made a board admin.
const ASSIGN_RULE_NEW =
  'The agent that does the card. Only an agent you lead may be set, meaning one your delegate lines reach (view_org shows them); any other agent is refused, unless the owner made you a board admin, which may set any agent. Leave it out to create the card unassigned.';
const ASSIGN_RULE =
  'The agent that does the card. Only an agent you lead may be set, meaning one your delegate lines reach (view_org shows them). To change or clear an assignee already set you must lead that current assignee too, and any other change is refused, unless the owner made you a board admin, which may assign any card to any agent. Changing the assignee of an inProgress card puts it back in queued for the new assignee to accept. Null unassigns. Leave it out to keep the current assignee.';

const updateInput = {
  id: id.describe('The card number'),
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The version you last read; required when you change notes'),
  title: z.string().optional().describe(TITLE),
  notes: z
    .string()
    .optional()
    .describe(`The notes, whole, up to 200,000 characters. Needs version. ${OWNER_MARKDOWN_FIELD}`),
  exitTest: z.string().nullable().optional().describe('What proves the card done; null clears it'),
  links: z.array(z.string()).optional().describe(`${LINKS}; replaces the list`),
  dependsOn: z
    .array(id)
    .optional()
    .describe(
      "Card numbers this card waits on, up to 200, each one you can see; replaces the list. Only the card's lead, or its creator while it is unassigned, or a board admin, may change it, and no chain may lead back to the card",
    ),
  assignedAgentId: id.nullable().optional().describe(ASSIGN_RULE),
  projectId: id.nullable().optional().describe(`${PROJECT}; null clears it`),
  planId: id.nullable().optional().describe('A plan id; null clears it'),
  trigger: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('text'), text: z.string() }),
      z.object({ kind: z.literal('cardDone'), taskId: id, text: z.string().optional() }),
      z.object({
        kind: z.literal('date'),
        at: z.string().describe('An ISO time with its zone, such as 2026-11-02T09:00:00Z'),
        text: z.string().optional(),
      }),
      z.object({
        kind: z.literal('fileChange'),
        path: z.string().describe('Relative to the repository root; a folder or a glob'),
        text: z.string().optional(),
      }),
    ])
    .nullable()
    .optional()
    .describe('When a parked card returns to backlog; null clears it'),
  addSteps: z
    .array(z.string())
    .optional()
    .describe(
      'Checklist steps to append, each 1 to 2000 characters and each an action to do and tick when done. Decisions, logs and findings go in notes, not here',
    ),
  tickSteps: z
    .array(z.object({ stepId: id, done: z.boolean() }))
    .optional()
    .describe('Steps to tick or untick'),
  orderSteps: z
    .array(id)
    .optional()
    .describe('stepIds to put first, in this order; the other steps follow'),
};

const createInput = {
  title: z.string().describe(TITLE),
  notes: z.string().optional().describe(`Up to 200,000 characters. ${OWNER_MARKDOWN_FIELD}`),
  exitTest: z.string().optional().describe('What proves the card done'),
  links: z.array(z.string()).optional().describe(LINKS),
  dependsOn: z
    .array(id)
    .optional()
    .describe('Card numbers this card waits on, up to 200, each one you can see'),
  assignedAgentId: id.optional().describe(ASSIGN_RULE_NEW),
  projectId: id.optional().describe(PROJECT),
  planId: id.optional().describe('A plan id'),
};

export const updateTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof updateInput>> =>
  tool(
    'update_task',
    UPDATE_TASK_DESCRIPTION,
    updateInput,
    async ({ id: taskId, version, addSteps, tickSteps, orderSteps, ...fields }) => {
      try {
        const { task, todos } = await ops.taskUpdate({
          id: taskId,
          version,
          fields,
          todos: {
            add: addSteps,
            tick: tickSteps?.map(({ stepId, done }) => ({ id: stepId, done })),
            order: orderSteps,
          },
        });
        return toolText(
          [
            `Card #${task.id} saved: ${task.status}, version ${task.version}.`,
            ...(todos.length === 0
              ? []
              : [
                  `Checklist changed: ${todos.map((todo) => `${escapePromptText(todo.text)} (stepId ${todo.id}, ${todo.done ? 'done' : 'open'})`).join('; ')}`,
                ]),
          ].join('\n'),
        );
      } catch (error) {
        return failure('Update refused', error);
      }
    },
  );

export const createTaskTool = (ops: HubOps): ReturnType<typeof tool<typeof createInput>> =>
  tool('create_task', CREATE_TASK_DESCRIPTION, createInput, async (input) => {
    try {
      const task = await ops.taskCreate(input);
      return toolText(`Card created.\n${cardHeader(task).join('\n')}`);
    } catch (error) {
      return failure('Create refused', error);
    }
  });
