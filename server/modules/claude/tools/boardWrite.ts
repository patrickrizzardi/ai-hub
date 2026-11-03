import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { cardHeader } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * update_task, create_task and create_plan: an agent's edits to the task board. update_task works
 * on the latest row, except that an edit of the notes carries the version the agent last read, so
 * neither it nor the owner overwrites the other's notes unseen (board/tasks.ts updateTaskAsAgent).
 * create_task always makes a backlog card, and create_plan a plan row that groups cards. Granted by
 * attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const UPDATE_TASK_DESCRIPTION =
  "Edit a task board card you may change (your own, one you lead, one you created, or a status you hold a grant on): title, notes, exitTest, links, dependsOn, assignedAgentId, projectId, planId, trigger, checks, highRisk, and its checklist; a field left out stays as it is. checks and highRisk decide what proves the card done, so only a lead of the agent the card is assigned to may set them (never that agent itself, its creator or a grant holder; the owner may too); each change is a line in the card history. On a card with checks, projectId (where they run) is a lead's to change in the same way, and a card with checks must stay in a project its assignee is attached to (list_agents shows each agent's projects). A card with checks has an exitTest the hub writes from them, which cannot be edited: change checks instead (checks [] with an exitTest removes them and keeps that exitTest). trigger, on a parked card only (null clears it): text; cardDone with the taskId of a card you see; date with at, an ISO time (a past time fires at once); or fileChange with path, a path, folder or glob in the project of the card, firing when a commit touching it lands on the main branch of that project workspace (the hub does not fetch). Fields other than notes apply to the card as it is now. Editing notes needs version, the one read_task showed; if the card changed since, nothing is saved and you get the current title, version and notes to merge from. Checklist: addSteps appends steps, tickSteps sets done on steps by stepId, orderSteps lists stepIds to put first in that order. Status changes are move_task.";

export const CREATE_TASK_DESCRIPTION =
  'Add a card to the task board backlog and answer with it. Only title is required. Lead sequence: create the card assigned to the worker, move it to queued, watch it (or rely on the default watch), then dispatch the worker naming the card number. A backlog card cannot be accepted. You can read and edit a card you created. You may assign the card only to an agent you lead (one your delegate lines reach), or leave it unassigned.';

export const CREATE_PLAN_DESCRIPTION =
  "Add a plan to the task board: a titled row, optionally in one of the owner's projects and with the plan written out in markdown as its body, that cards are grouped under by their planId. Answers with the new plan's id. Cards then follow the lead sequence in create_task.";

const id = z.number().int().positive();

const TITLE = '1 to 300 characters';
const LINKS = 'Contract and schema paths or urls, up to 100, each 1 to 2000 characters';
const PROJECT = "One of the owner's projects (list_projects lists them)";

// Who a card may be assigned to (board/permission.ts assertMayAssign): the agents the caller leads,
// meaning those its delegate lines reach (view_org shows them). The owner may assign anyone.
const ASSIGN_RULE_NEW =
  'The agent that does the card. Only an agent you lead may be set, meaning one your delegate lines reach (view_org shows them); any other agent is refused. Leave it out to create the card unassigned.';
const ASSIGN_RULE =
  'The agent that does the card. Only an agent you lead may be set, meaning one your delegate lines reach (view_org shows them). To change or clear an assignee already set you must lead that current assignee too, and any other change is refused. Null unassigns. Leave it out to keep the current assignee.';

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
    .describe('The notes, whole; markdown, up to 200,000 characters. Needs version'),
  exitTest: z
    .string()
    .nullable()
    .optional()
    .describe(
      'What proves the card done; null clears it. Refused on a card with checks, whose exitTest the hub writes, unless the same edit sets checks to []',
    ),
  checks: z
    .array(
      z.union([
        z.object({ command: z.string() }).describe('A shell command the hub runs; exit 0 passes'),
        z.object({ human: z.string() }).describe('What the owner looks at before approving'),
      ]),
    )
    .optional()
    .describe(
      "The acceptance checks, whole, replacing the list; [] removes them. Up to 20, each 1 to 4000 characters. A command runs with sh against a frozen, read-only copy of the project's files as they were when the card was moved to done (ignored files left out, the project's own node_modules copied in, and no git history, so a command that runs git fails), with no network and a 10 minute limit. Only a lead of the assignee may set them",
    ),
  highRisk: z
    .boolean()
    .optional()
    .describe(
      "True: a passing check run still waits on the owner's approval before done. Only a lead of the assignee may set it",
    ),
  highRiskReason: z
    .string()
    .optional()
    .describe('Why it is high-risk, 1 to 2000 characters; only with highRisk true'),
  links: z.array(z.string()).optional().describe(`${LINKS}; replaces the list`),
  dependsOn: z
    .array(id)
    .optional()
    .describe(
      "Card numbers this card waits on, up to 200, each one you can see; replaces the list. Only the card's lead, or its creator while it is unassigned, may change it, and no chain may lead back to the card",
    ),
  assignedAgentId: id.nullable().optional().describe(ASSIGN_RULE),
  projectId: id
    .nullable()
    .optional()
    .describe(
      `${PROJECT}; null clears it. On a card with checks only a lead of the assignee may change it, and only to a project the assignee is attached to`,
    ),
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
    .describe('Checklist steps to append, each 1 to 2000 characters'),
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
  notes: z.string().optional().describe('Markdown, up to 200,000 characters'),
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

const planInput = {
  title: z.string().describe(TITLE),
  projectId: id.optional().describe(PROJECT),
  body: z.string().optional().describe('The plan, in markdown, up to 200,000 characters'),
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
                  `Checklist changed: ${todos.map((todo) => `${todo.text} (stepId ${todo.id}, ${todo.done ? 'done' : 'open'})`).join('; ')}`,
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

export const createPlanTool = (ops: HubOps): ReturnType<typeof tool<typeof planInput>> =>
  tool('create_plan', CREATE_PLAN_DESCRIPTION, planInput, async (input) => {
    try {
      const plan = await ops.planCreate(input);
      return toolText(`Plan ${plan.id} "${plan.title}" created.`);
    } catch (error) {
      return failure('Create refused', error);
    }
  });
