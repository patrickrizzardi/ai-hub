import * as v from 'valibot';
import {
  ClaimsSchema,
  TaskCreateSchema,
  TaskFieldsSchema,
  UnderstandingSchema,
  VerdictSchema,
} from '../../../shared/validation/Board';
import type { TaskView } from '../../../shared/validation/Board';
import { HubSuggestionFileSchema } from '../../../shared/validation/HubSuggestion';
import { LessonRecordSchema, LessonReviewSchema } from '../../../shared/validation/Lesson';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import { readBoardAs, readPlanAs, readTaskAs } from '../board/agentReads';
import { readAarPack, submitAar } from '../board/aar';
import { BoardError } from '../board/errors';
import { groundingOf, recordUnderstanding } from '../board/execution';
import { fileSuggestion } from '../board/hubSuggestions';
import {
  markLessonApplied,
  recordLesson,
  reviewableLessons,
  reviewLessonAsAgent,
} from '../board/lessons';
import { acceptTask, moveTask } from '../board/moves';
import { createTask, updateTaskAsAgent } from '../board/tasks';
import { escalateTask, submitVerdict } from '../board/verify';
import { assertSees } from '../board/visibility';
import { applyDefaultWatch, heldCards, unwatchAs, watchAs } from '../board/watches';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { escapePromptText, neutralizePromptTags } from '../notes/promptText';
import { issuesText } from '../validation/issueText';
import { understandingMessage } from './hubMessage';
import { stillGranted } from './hubGrant';
import { refuseOrderedAsk } from './ownerAskCheck';

/*
 * The hub operations behind the task board tools (claude/tools/boardRead.ts, boardMoves.ts,
 * boardWrite.ts), the lesson tools (claude/tools/lessons.ts) and suggest_hub_change
 * (claude/tools/suggestions.ts), bound to the calling session's user, agent and session, which are
 * the actor of every write: the identity comes from the run, never from the tool's arguments. Each tool is
 * granted by attaching it to the agent (org/reach.ts grantedHubTools) and every call checks the
 * grant again first (hubGrant.ts), then asks the board module, which decides what the agent sees
 * and may do (board/visibility.ts, board/permission.ts). Writes publish rowUpdated frames exactly as
 * the owner's do.
 *
 * The default watch (board/watches.ts) is applied here, after the write it follows has committed
 * (for accept_task, before that write's change is told, so the dispatcher is woken by the accept):
 * accept_task gives it to the accepting session's dispatcher (its parent, the one session that can
 * address it), and dispatch_agent to an existing session gives it to the caller (watchHeld). It
 * never fails the call it follows: the accept or the dispatch stands, and a failure is logged.
 *
 * read_aar_pack and submit_aar (aarRead, aarSubmit) are a plan's after action review (board/aar.ts),
 * attach-granted like the lesson tools.
 *
 * submit_verdict (taskVerdict) is no attach-granted tool: the agent's verifierLens grants it, and the
 * board refuses it from any session but the one launched to verify that card.
 *
 * accept_task answers with the card's grounding (board/execution.ts), read once the accept has
 * committed; report_understanding is made in hubOps.ts with the run's hub-message path
 * (understandingOp).
 *
 * What the board refuses reaches the agent as the tool's error: a card it may not see as "Card not
 * found", a refused move or a stale notes edit as 409 text carrying the card's status and version,
 * and, for the notes edit, its title and notes so the agent can merge.
 */

type Caller = HubCaller & { agentId: number };

// The card a conflict carries, in the words the agent reads.
const currentText = (task: TaskView, withNotes: boolean): string =>
  withNotes
    ? `Current card #${task.id}: "${escapePromptText(task.title)}", ${task.status}, version ${task.version}. Current notes:\n${task.notes === '' ? '(empty)' : neutralizePromptTags(task.notes)}`
    : `Current card #${task.id}: ${task.status}, version ${task.version}.`;

const asToolError = (error: unknown, withNotes = false): unknown => {
  if (error instanceof BoardError) {
    const { current } = error;
    return new HubToolError(
      error.kind === 'conflict' && current !== undefined && 'notes' in current
        ? `${error.message}. ${currentText(current, withNotes)}`
        : error.message,
    );
  }
  if (error instanceof v.ValiError) return new HubToolError(issuesText(error.issues));
  return error;
};

// Runs a board call as the caller after the grant check, turning the board's refusals into the tool's.
const guarded = async <T>(
  caller: Caller,
  tool: Parameters<typeof stillGranted>[1],
  work: () => Promise<T>,
  withNotes = false,
): Promise<T> => {
  await stillGranted(caller, tool);
  try {
    return await work();
  } catch (error) {
    throw asToolError(error, withNotes);
  }
};

// The default watch, logged rather than thrown (see the header).
const defaultWatch = async (
  userId: number,
  dispatcher: () => Promise<string | null>,
  cards: () => Promise<ReadonlyArray<{ id: number; planId: number | null }>>,
): Promise<void> => {
  try {
    const dispatcherId = await dispatcher();
    if (dispatcherId === null) return;
    await applyDefaultWatch(userId, dispatcherId, await cards());
  } catch (error) {
    console.error('The default watch failed', error);
  }
};

const assertOwnerAskIsNew = async (
  caller: Caller,
  id: number,
  reason: string | undefined,
): Promise<void> => {
  const { userId, agentId, sessionId } = caller;
  const card = await assertSees(userId, agentId, id, sessionId)
    .then(async () => Task.findOne({ attributes: ['title', 'notes'], where: { id, userId } }))
    .catch(() => null);
  if (card === null) return;
  const refusal = await refuseOrderedAsk(
    { userId, sessionId },
    { title: card.title, notes: card.notes, reason: reason ?? '' },
  );
  if (refusal !== null) throw new HubToolError(refusal);
};

const parentOf = async (userId: number, sessionId: string): Promise<string | null> =>
  (await Session.findOne({ attributes: ['parentSessionId'], where: { id: sessionId, userId } }))
    ?.parentSessionId ?? null;

/*
 * report_understanding. It is made with the hub-message path of the run (hubOps.ts), which this file
 * cannot import from dispatch.ts. The worker's dispatcher (its parent session, the one session that
 * can address it, as for the default watch) is told about the unclear points once the history line is
 * written; the worker does not wait on it, and a dispatcher that cannot take the message is logged
 * while the history line stands.
 */
export const understandingOp =
  (
    caller: Caller,
    tell: (sessionId: string, text: string) => Promise<void>,
  ): HubOps['taskUnderstanding'] =>
  async ({ id, ...input }) =>
    guarded(caller, 'mcp__hub__report_understanding', async () => {
      const { userId, agentId, sessionId } = caller;
      const understanding = v.parse(UnderstandingSchema, input);
      const card = await recordUnderstanding(
        userId,
        { kind: 'agent', agentId, sessionId },
        id,
        understanding,
      );
      if (understanding.unclear.length === 0) return { ...card, told: 'nobody needed' as const };
      const dispatcher = await parentOf(userId, sessionId);
      if (dispatcher === null) return { ...card, told: 'no dispatcher' as const };
      try {
        await tell(dispatcher, understandingMessage({ ...card, sessionId, ...understanding }));
        return { ...card, told: 'dispatcher' as const };
      } catch (error) {
        console.error(`Telling session ${dispatcher} what card ${id} left unclear failed`, error);
        return { ...card, told: 'not delivered' as const };
      }
    });

/*
 * The card a new agent is sent for (dispatch_agent's taskId): only one the caller itself sees, as the
 * session it is (so a worker sent for a card may send a fixer for it, and nothing more). A card it
 * cannot see answers the same "Card not found" as read_task, whether it is another user's or missing.
 */
export const cardSentFor = async (
  caller: { userId: number; agentId: number; sessionId: string },
  taskId: number,
): Promise<number> => {
  try {
    await assertSees(caller.userId, caller.agentId, taskId, caller.sessionId);
  } catch (error) {
    throw asToolError(error);
  }
  return taskId;
};

export const boardOps = (
  caller: Caller,
): Pick<
  HubOps,
  | 'boardRead'
  | 'taskRead'
  | 'planRead'
  | 'taskAccept'
  | 'taskMove'
  | 'taskEscalate'
  | 'taskVerdict'
  | 'aarRead'
  | 'aarSubmit'
  | 'taskUpdate'
  | 'taskCreate'
  | 'lessonRecord'
  | 'lessonReview'
  | 'lessonsReviewable'
  | 'lessonMarkApplied'
  | 'suggestionFile'
  | 'taskWatch'
  | 'taskUnwatch'
  | 'watchHeld'
> => {
  const { userId, agentId, sessionId } = caller;
  const actor = { kind: 'agent', agentId, sessionId } as const;
  return {
    boardRead: async (filter) =>
      guarded(caller, 'mcp__hub__read_board', async () =>
        readBoardAs(userId, agentId, filter, sessionId),
      ),
    taskRead: async (id) =>
      guarded(caller, 'mcp__hub__read_task', async () =>
        readTaskAs(userId, agentId, id, sessionId),
      ),
    planRead: async (id) =>
      guarded(caller, 'mcp__hub__read_plan', async () => readPlanAs(userId, agentId, id)),
    taskAccept: async (id) =>
      guarded(caller, 'mcp__hub__accept_task', async () => {
        // The default watch is added between the accept's commit and the telling of its change, so
        // the one telling reaches the dispatcher once, as it does a dispatcher that watched already.
        const task = await acceptTask(userId, actor, id, async (accepted) =>
          defaultWatch(
            userId,
            async () => parentOf(userId, sessionId),
            async () => Promise.resolve([accepted]),
          ),
        );
        // The accept stands whatever the reading of its grounding does.
        const grounding = await groundingOf(userId, task.id).catch((error: unknown) => {
          console.error(`Reading the grounding of card ${task.id} failed`, error);
          return `Card #${task.id} was accepted, but its grounding could not be read: call read_task for it.`;
        });
        return { task, grounding };
      }),
    taskMove: async ({ id, ...request }) =>
      guarded(caller, 'mcp__hub__move_task', async () => {
        const { to, reason, blockedBy, noSteps, skippedSteps, claims } = request;
        if (to === 'blocked' && blockedBy === 'patrick') {
          await assertOwnerAskIsNew(caller, id, reason);
        }
        return moveTask(userId, actor, id, {
          to,
          reason: reason ?? undefined,
          blockedBy: blockedBy ?? undefined,
          noSteps: noSteps ?? undefined,
          skippedSteps: skippedSteps ?? undefined,
          claims: claims === undefined ? undefined : v.parse(ClaimsSchema, claims),
        });
      }),
    // move_task with escalate: the same grant as a move
    taskEscalate: async ({ id, reason }) =>
      guarded(caller, 'mcp__hub__move_task', async () =>
        escalateTask(userId, actor, id, {
          reason,
          beforeLandingOnOwner: async () => assertOwnerAskIsNew(caller, id, reason),
        }),
      ),
    // granted by the agent's verifierLens, not by attaching, so no attach check: the verification
    // row naming this session is what lets it answer (board/verify.ts)
    taskVerdict: async ({ taskId, ...input }) => {
      try {
        return await submitVerdict(userId, sessionId, taskId, v.parse(VerdictSchema, input));
      } catch (error) {
        throw asToolError(error);
      }
    },

    aarRead: async (planId) =>
      guarded(caller, 'mcp__hub__read_aar_pack', async () => readAarPack(userId, agentId, planId)),
    aarSubmit: async ({ planId, answers }) =>
      guarded(caller, 'mcp__hub__submit_aar', async () =>
        submitAar(userId, agentId, planId, answers),
      ),
    taskUpdate: async ({ id, version, fields, todos }) =>
      guarded(
        caller,
        'mcp__hub__update_task',
        async () =>
          updateTaskAsAgent(userId, actor, id, {
            version,
            fields: v.parse(TaskFieldsSchema, fields),
            todos,
          }),
        true,
      ),
    taskCreate: async (input) =>
      guarded(caller, 'mcp__hub__create_task', async () =>
        createTask(userId, actor, v.parse(TaskCreateSchema, input)),
      ),
    lessonRecord: async (input) =>
      guarded(caller, 'mcp__hub__record_lesson', async () =>
        recordLesson(userId, { agentId }, v.parse(LessonRecordSchema, input)),
      ),
    lessonReview: async ({ id, ...review }) =>
      guarded(caller, 'mcp__hub__review_lesson', async () =>
        reviewLessonAsAgent(userId, agentId, id, v.parse(LessonReviewSchema, review)),
      ),
    lessonsReviewable: async () =>
      guarded(caller, 'mcp__hub__review_lesson', async () => reviewableLessons(userId, agentId)),
    lessonMarkApplied: async ({ id }) =>
      guarded(caller, 'mcp__hub__mark_lesson_applied', async () =>
        markLessonApplied(userId, agentId, sessionId, id),
      ),
    suggestionFile: async (input) =>
      guarded(caller, 'mcp__hub__suggest_hub_change', async () =>
        fileSuggestion(userId, { agentId, sessionId }, v.parse(HubSuggestionFileSchema, input)),
      ),
    taskWatch: async (target) =>
      guarded(caller, 'mcp__hub__watch', async () => watchAs(userId, agentId, sessionId, target)),
    taskUnwatch: async (target) =>
      guarded(caller, 'mcp__hub__unwatch', async () => unwatchAs(userId, sessionId, target)),
    watchHeld: async (heldBy) =>
      defaultWatch(
        userId,
        async () => Promise.resolve(sessionId),
        async () => heldCards(heldBy),
      ),
  };
};
