import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { MAX_FILE_TRIGGERS } from '../../board/triggers';
import { escapePromptText } from '../../notes/promptText';
import { cardHeader } from './boardText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import {
  alreadyExistsSchema,
  briefFieldSchemas,
  cardKindSchema,
  parseNewCard,
} from './briefFields';
import { OWNER_READS } from '../../../../shared/ownerText';
import { BOARD_TITLE_MAX } from '../../../../shared/validation/Board';

export const UPDATE_TASK_DESCRIPTION = `Edits a task board card you may change and answers with it as saved: the fields you name, its trigger and its checklist; a field left out stays as it is. You may change your own card, one you lead or created, or one whose status you hold a grant on. Editing notes needs the version read_task showed: a card changed since saves nothing and answers with its current title, version and notes to merge from. Other fields apply to the card as it is now. A project holds at most ${MAX_FILE_TRIGGERS} waiting fileChange triggers. verifyLenses sets the lenses whose verifiers check the card when it is finished; setting them on a card already in needsReview with no round running starts the round. ["none"] with verifyNoneReason says nothing on the card needs review.`;

export const CREATE_TASK_DESCRIPTION = `Adds a card to the task board backlog and answers with it. A backlog card cannot be accepted: move_task queues it first, and only the agent it is assigned to accepts it. It writes no plan: planId puts the card under a plan that exists. verifyLenses is required: a card without it is refused. Pick the lenses whose standard applies to the card; a card with nothing to review takes ["none"] with verifyNoneReason. kind, intent and facts are required, and a card of kind "feature" also needs alreadyExists.`;

const id = z.number().int().positive();

const NOTES_MAX = 200_000;
const LINKS_MAX = 100;
const SHORT_TEXT_MAX = 2000;
const DEPENDS_ON_MAX = 200;

const CARD_ID = 'The card number, as read_board lists it';
const PROJECT = "One of the owner's projects (list_projects lists them)";
const LINKS = 'Contract and schema paths or urls';
const SHORT_TEXT = z.string().min(1).max(SHORT_TEXT_MAX);

const ASSIGNEE_NEW = 'The agent that does the card. Left out: unassigned';
const ASSIGNEE =
  'To change or clear an assignee already set you must lead that assignee too. Null unassigns. On an inProgress card a change puts it back in queued: the new assignee starts it with accept_task, and the session that held it is told it lost the card';

const trigger = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), text: SHORT_TEXT.describe('For a person to judge') }),
    z.object({
      kind: z.literal('cardDone'),
      taskId: id.describe(
        'A card other than this one, as read_board lists them; the trigger fires when it reaches done',
      ),
      text: SHORT_TEXT.optional(),
    }),
    z.object({
      kind: z.literal('date'),
      at: z.string().describe('An ISO time with its zone, such as 2026-11-02T09:00:00Z'),
      text: SHORT_TEXT.optional(),
    }),
    z.object({
      kind: z.literal('fileChange'),
      path: z
        .string()
        .min(1)
        .max(1000)
        .describe(
          "Relative to the repository root; a folder or a glob. Fires when a commit touching it lands on the main branch of the card's project workspace (the hub does not fetch)",
        ),
      text: SHORT_TEXT.optional(),
    }),
  ])
  .nullable()
  .optional()
  .describe(
    `When a parked card returns to backlog; only a parked card has one; null clears it; one already met when set fires at once. A fileChange trigger needs the card in a project whose workspace is ready; a card with an unfired fileChange trigger refuses a projectId change unless the same call sets or clears the trigger`,
  );

const updateInput = {
  id: id.describe(CARD_ID),
  version: z.number().int().positive().optional().describe('From read_task; ignored without notes'),
  title: z.string().min(1).max(BOARD_TITLE_MAX).optional(),
  notes: z.string().max(NOTES_MAX).optional().describe(`The notes, whole. ${OWNER_READS}`),
  exitTest: z
    .string()
    .max(NOTES_MAX)
    .nullable()
    .optional()
    .describe('What proves the card done; null clears it'),
  links: z.array(SHORT_TEXT).max(LINKS_MAX).optional().describe(`${LINKS}; replaces the list`),
  dependsOn: z
    .array(id)
    .max(DEPENDS_ON_MAX)
    .optional()
    .describe(
      "Cards this card waits on; replaces the list. Only the card's lead, or its creator while it is unassigned, may change it; a chain leading back to the card is refused",
    ),
  assignedAgentId: id.nullable().optional().describe(ASSIGNEE),
  verifyLenses: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe('Replaces the list; an unknown lens is refused with the valid ones'),
  verifyNoneReason: z
    .string()
    .min(1)
    .max(SHORT_TEXT_MAX)
    .optional()
    .describe('Written on the card and in its history'),
  projectId: id.nullable().optional().describe(`${PROJECT}; null clears it`),
  planId: id.nullable().optional().describe('A plan id, as read_board lists them; null clears it'),
  trigger,
  addSteps: z.array(SHORT_TEXT).optional().describe('Checklist steps to append'),
  tickSteps: z
    .array(
      z.object({
        stepId: id.describe('From read_task, or from the answer to addSteps'),
        done: z.boolean().describe('false unticks'),
      }),
    )
    .optional(),
  orderSteps: z
    .array(id)
    .optional()
    .describe(
      'stepIds, as read_task shows them, to put first in this order; the other steps follow',
    ),
};

const createInput = {
  title: z.string().min(1).max(BOARD_TITLE_MAX),
  notes: z.string().max(NOTES_MAX).optional().describe(OWNER_READS),
  exitTest: z.string().max(NOTES_MAX).optional().describe('What proves the card done'),
  links: z.array(SHORT_TEXT).max(LINKS_MAX).optional().describe(LINKS),
  dependsOn: z.array(id).max(DEPENDS_ON_MAX).optional().describe('Cards this card waits on'),
  assignedAgentId: id.optional().describe(ASSIGNEE_NEW),
  projectId: id.optional().describe(PROJECT),
  planId: id.optional().describe('An existing plan, as read_board lists them'),
  verifyLenses: z
    .array(z.string().min(1).max(100))
    .max(20)
    .optional()
    .describe('Lenses of the verifier agents allowed for the card'),
  verifyNoneReason: z
    .string()
    .min(1)
    .max(SHORT_TEXT_MAX)
    .optional()
    .describe('The reason for "none", kept in the card history'),
  kind: cardKindSchema,
  ...briefFieldSchemas,
  alreadyExists: alreadyExistsSchema,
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
    const { kind, intent, facts, alreadyExists, notes, ...card } = input;
    const checked = parseNewCard({ kind, intent, facts, alreadyExists });
    if ('refused' in checked) return toolText(`Create refused: ${checked.refused}`, true);
    const fullNotes = notes === undefined ? checked.notesTail : `${notes}\n\n${checked.notesTail}`;
    if (fullNotes.length > NOTES_MAX) {
      return toolText(
        `Create refused: notes with the intent and facts are over ${NOTES_MAX} characters; shorten notes.`,
        true,
      );
    }
    try {
      if (checked.scoutCardId !== null) await ops.taskRead(checked.scoutCardId);
      const task = await ops.taskCreate({ ...card, notes: fullNotes });
      return toolText(`Card created.\n${cardHeader(task).join('\n')}`);
    } catch (error) {
      return failure('Create refused', error);
    }
  });
