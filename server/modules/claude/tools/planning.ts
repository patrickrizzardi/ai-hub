import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { MIN_ACTION_WORDS, MIN_QUOTE_WORDS } from '../../../../shared/planning/checks';
import { LARGE_AGENTS, LARGE_AREAS } from '../../../../shared/planning/route';
import type {
  PlanOutcome,
  PlanSessionView,
  PlanStep,
} from '../../../../shared/validation/PlanSession';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * plan_start, plan_answer, plan_defer, plan_revisit and plan_status: an agent's guided planning
 * session (planning/sessions.ts), which asks the planning questions one at a time
 * (shared/planning/sequences.ts), checks each answer, and routes the work. Granted by attaching each
 * to the agent (shared/validation/Claude.ts attachedHubTools). Every answer names the session's
 * state and the question to answer next, so the agent never has to remember where it was.
 */

export const PLAN_START_DESCRIPTION = `Open a guided planning session for a piece of work and get its first question. The session asks the routing questions one at a time (R1 kind, R2 objective, R3 intent, R4 size, R5 hard to undo, R6 unknowns), checks each answer, and routes the work: one area, one agent, no unknowns and nothing hard to undo becomes one card on the task board with no plan; anything bigger goes on to rapid operational planning, whose questions the hub does not have yet, so the session waits there. Large work (${LARGE_AREAS} areas or ${LARGE_AGENTS} agents or more) that is hard to undo would use MDMP, an unclear problem or several deliverables strategic planning, and a question, simulation or campaign its own style; none of those is built, so the session records the route and offers rapid operational instead. Answers at once with the session's planSessionId and the first question. The session is stored and belongs to your agent: only runs of your agent can continue it, in this run or a later one. plan_answer answers, plan_defer skips a question for now, plan_revisit goes back, plan_status reads where a session is. A session cannot be deleted.`;

export const PLAN_ANSWER_DESCRIPTION = `Answer a question of one of your planning sessions: the current one, or one you deferred, named by its key. The answer is a JSON object in the shape the question shows. The hub checks it before saving anything: the shape; R2: each exit test's does names an action in at least ${MIN_ACTION_WORDS} words; R3: a quote must be at least ${MIN_QUOTE_WORDS} of the owner's own words, found exactly (only whitespace may differ) in a message the owner wrote in one of their sessions, while a proposal files a card "Approve intent: ..." blocked on the owner, and the session waits until they answer it (you are woken with the answer; then call plan_status); R4: every path must exist in the workspace of your session's project, relative to the repository root (a session with no project may name systems only); R5 and R6: a list, or none: true; each R6 unknown is a question ending in ? that lists where you searched and what for. A refused answer saves nothing and comes back with why and the question again. A passing answer is saved with its time, and the answer is the next question. The last routing answer routes the work: for a single card, the hub creates it in the backlog as your card, unassigned, in your session's project, with the exit test as its acceptance check and the steps work and right, and the session is committed. A question already answered is changed with plan_revisit first. Refused while the session waits on the owner, and once it is committed or abandoned.`;

export const PLAN_DEFER_DESCRIPTION =
  'Skip the current question of one of your planning sessions for now: it stays needed, and the session moves on to the next question. Answer it later with plan_answer and its key; routing does not finish, and no card is made, while a question it needs is deferred. Only the current question can be deferred. Answers at once with the next question. Refused while the session waits on the owner, and once it is committed or abandoned.';

export const PLAN_REVISIT_DESCRIPTION =
  'Reopen an answered or deferred question of one of your planning sessions, and every answer built on it (R7, the route choice, is built on R1, R2, R4, R5 and R6). Reopened questions keep their old answer to read, and are asked again in order, earliest first; answer each with plan_answer. Only questions of the sequence the session is on can be revisited: once routing has moved the session on, start a new session with plan_start. Answers at once with the session and its current question. Refused while the session waits on the owner, and once it is committed or abandoned.';

export const PLAN_STATUS_DESCRIPTION =
  "Read one of your planning sessions: its sequence and status, every answer with its time and status, what is still needed, the route the answers point to, and the current question. If the session waited on the owner's answer to a proposed intent and that answer has come, it is taken in first: approved, R3 stands and the approval card is closed; rejected, R3 reopens with the owner's note. Leave planSessionId out to list your open and waiting sessions, newest first, up to 20. Changes nothing else.";

const id = z.number().int().positive();
const SESSION = 'The planning session, by the planSessionId plan_start or plan_status gave';
const KEY = 'The question, by the key it is shown with, such as R1';

const keyed = {
  planSessionId: id.describe(SESSION),
  questionKey: z.string().describe(KEY),
};

const answerInput = {
  ...keyed,
  answer: z
    .record(z.string(), z.unknown())
    .describe('The answer, a JSON object in the shape the question shows'),
};

const statusInput = {
  planSessionId: id
    .optional()
    .describe(`${SESSION}. Leave it out to list your open and waiting sessions`),
};

const SEQUENCE_NAMES: Record<PlanSessionView['sequence'], string> = {
  routing: 'routing',
  rapid: 'rapid operational',
};

const outcomeText = (outcome: PlanOutcome, session: PlanSessionView): string => {
  switch (outcome.kind) {
    case 'awaiting':
      return `Your proposed intent is on card #${outcome.taskId}, blocked on the owner. The session waits: you are woken when the owner answers; then call plan_status with planSessionId ${session.id}.`;
    case 'decided':
      return outcome.approved
        ? 'The owner approved the proposed intent; R3 stands.'
        : `The owner did not approve the proposed intent${outcome.note === null ? '' : `: ${outcome.note}`}. R3 is reopened: quote the owner, or propose again.`;
    case 'card':
      return `Routing ended at one card: card #${outcome.taskId} is in the backlog as your card, with the exit test as its acceptance check and the steps work and right. Assign and queue it as create_task describes. This session is committed.`;
    case 'sequence':
      return outcome.built
        ? `The work goes on to ${SEQUENCE_NAMES[outcome.sequence]} planning.`
        : `The work goes on to ${SEQUENCE_NAMES[outcome.sequence]} planning, whose questions the hub does not have yet: the session waits at that sequence. Route recorded: ${session.routedTo ?? 'none'}.`;
    case 'abandoned':
      return `The session is abandoned at the route choice. Route recorded: ${session.routedTo ?? 'none'}.`;
    default:
      return '';
  }
};

const sessionText = (session: PlanSessionView): Array<string> => [
  `Plan session ${session.id}: ${SEQUENCE_NAMES[session.sequence]} questions, ${session.status}, version ${session.version}.${session.routedTo === null ? '' : ` Routed to ${session.routedTo}.`}${session.taskId === null ? '' : ` Card #${session.taskId}.`}`,
  ...(session.awaitingTaskId === null
    ? []
    : [`Waiting on the owner's answer to card #${session.awaitingTaskId}.`]),
  ...(session.answers.length === 0
    ? []
    : [
        'Answers:',
        ...session.answers.map(
          (answer) =>
            `- ${answer.questionKey} ${answer.status} at ${answer.answeredAt}${answer.revisedAt === null ? '' : `, changed ${answer.revisedAt}`}${answer.note === null ? '' : ` (${answer.note})`}: ${answer.answer === null ? 'no answer' : JSON.stringify(answer.answer)}`,
        ),
      ]),
  ...(session.open.length === 0 ? [] : [`Still needed: ${session.open.join(', ')}.`]),
  ...(session.route === null ? [] : [`The answers so far route to: ${session.route}.`]),
  ...(session.current === null
    ? []
    : [
        `Current question ${session.current.key} (${session.current.title}): ${session.current.ask}`,
        `Answer shape: ${session.current.shape}`,
        `Answer with plan_answer: planSessionId ${session.id}, questionKey "${session.current.key}", answer.`,
      ]),
];

const stepText = (step: PlanStep): ToolText =>
  toolText(
    [
      ...(step.refused === null ? [] : [`Refused: ${step.refused}`]),
      ...step.outcomes.map((outcome) => outcomeText(outcome, step.session)),
      ...sessionText(step.session),
    ].join('\n'),
    step.refused !== null,
  );

export const planStartTool = (ops: HubOps): ReturnType<typeof tool<Record<string, never>>> =>
  tool('plan_start', PLAN_START_DESCRIPTION, {}, async () => {
    try {
      return stepText(await ops.planStart());
    } catch (error) {
      return failure('Start refused', error);
    }
  });

export const planAnswerTool = (ops: HubOps): ReturnType<typeof tool<typeof answerInput>> =>
  tool('plan_answer', PLAN_ANSWER_DESCRIPTION, answerInput, async (input) => {
    try {
      return stepText(await ops.planAnswer(input));
    } catch (error) {
      return failure('Answer refused', error);
    }
  });

export const planDeferTool = (ops: HubOps): ReturnType<typeof tool<typeof keyed>> =>
  tool('plan_defer', PLAN_DEFER_DESCRIPTION, keyed, async (input) => {
    try {
      return stepText(await ops.planDefer(input));
    } catch (error) {
      return failure('Defer refused', error);
    }
  });

export const planRevisitTool = (ops: HubOps): ReturnType<typeof tool<typeof keyed>> =>
  tool('plan_revisit', PLAN_REVISIT_DESCRIPTION, keyed, async (input) => {
    try {
      return stepText(await ops.planRevisit(input));
    } catch (error) {
      return failure('Revisit refused', error);
    }
  });

export const planStatusTool = (ops: HubOps): ReturnType<typeof tool<typeof statusInput>> =>
  tool('plan_status', PLAN_STATUS_DESCRIPTION, statusInput, async ({ planSessionId }) => {
    try {
      if (planSessionId !== undefined) return stepText(await ops.planStatus(planSessionId));
      const sessions = await ops.planList();
      return toolText(
        sessions.length === 0
          ? 'You have no open or waiting planning sessions; plan_start opens one.'
          : [
              'Your open and waiting planning sessions:',
              ...sessions.map(
                (session) =>
                  `- planSessionId ${session.id}: ${SEQUENCE_NAMES[session.sequence]}, ${session.status}${session.current === null ? '' : `, current question ${session.current.key}`}${session.open.length === 0 ? '' : `, still needed ${session.open.join(', ')}`}`,
              ),
            ].join('\n'),
      );
    } catch (error) {
      return failure('Status refused', error);
    }
  });
