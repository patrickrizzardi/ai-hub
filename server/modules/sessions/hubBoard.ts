import * as v from 'valibot';
import {
  BoardPlanCreateSchema,
  TaskCreateSchema,
  TaskFieldsSchema,
} from '../../../shared/validation/Board';
import type { TaskView } from '../../../shared/validation/Board';
import { LessonRecordSchema, LessonReviewSchema } from '../../../shared/validation/Lesson';
import Session from '../../database/models/Session';
import { readBoardAs, readTaskAs } from '../board/agentReads';
import { BoardError } from '../board/errors';
import { recordLesson, reviewableLessons, reviewLessonAsAgent } from '../board/lessons';
import { acceptTask, moveTask } from '../board/moves';
import { createPlan } from '../board/plans';
import { createTask, updateTaskAsAgent } from '../board/tasks';
import { applyDefaultWatch, heldCards, unwatchAs, watchAs } from '../board/watches';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { issuesText } from '../library/errors';
import { stillGranted } from './hubGrant';

/*
 * The hub operations behind the task board tools (claude/tools/boardRead.ts, boardMoves.ts,
 * boardWrite.ts) and the lesson tools (claude/tools/lessons.ts), bound to the calling session's user, agent and session, which are the actor of
 * every write: the identity comes from the run, never from the tool's arguments. Each tool is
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
 * What the board refuses reaches the agent as the tool's error: a card it may not see as "Card not
 * found", a refused move or a stale notes edit as 409 text carrying the card's status and version,
 * and, for the notes edit, its title and notes so the agent can merge.
 */

type Caller = HubCaller & { agentId: number };

// The card a conflict carries, in the words the agent reads.
const currentText = (task: TaskView, withNotes: boolean): string =>
  withNotes
    ? `Current card #${task.id}: "${task.title}", ${task.status}, version ${task.version}. Current notes:\n${task.notes === '' ? '(empty)' : task.notes}`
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
  if (error instanceof v.ValiError) return new HubToolError(issuesText(error));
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

const parentOf = async (userId: number, sessionId: string): Promise<string | null> =>
  (await Session.findOne({ attributes: ['parentSessionId'], where: { id: sessionId, userId } }))
    ?.parentSessionId ?? null;

export const boardOps = (
  caller: Caller,
): Pick<
  HubOps,
  | 'boardRead'
  | 'taskRead'
  | 'taskAccept'
  | 'taskMove'
  | 'taskUpdate'
  | 'taskCreate'
  | 'planCreate'
  | 'lessonRecord'
  | 'lessonReview'
  | 'lessonsReviewable'
  | 'taskWatch'
  | 'taskUnwatch'
  | 'watchHeld'
> => {
  const { userId, agentId, sessionId } = caller;
  const actor = { kind: 'agent', agentId, sessionId } as const;
  return {
    boardRead: async (filter) =>
      guarded(caller, 'mcp__hub__read_board', async () => readBoardAs(userId, agentId, filter)),
    taskRead: async (id) =>
      guarded(caller, 'mcp__hub__read_task', async () => readTaskAs(userId, agentId, id)),
    taskAccept: async (id) =>
      // The default watch is added between the accept's commit and the telling of its change, so
      // the one telling reaches the dispatcher once, as it does a dispatcher that watched already.
      guarded(caller, 'mcp__hub__accept_task', async () =>
        acceptTask(userId, actor, id, async (accepted) =>
          defaultWatch(
            userId,
            async () => parentOf(userId, sessionId),
            async () => Promise.resolve([accepted]),
          ),
        ),
      ),
    taskMove: async ({ id, ...request }) =>
      guarded(caller, 'mcp__hub__move_task', async () => {
        const { to, reason, blockedBy, noSteps } = request;
        return moveTask(userId, actor, id, {
          to,
          reason: reason ?? undefined,
          blockedBy: blockedBy ?? undefined,
          noSteps: noSteps ?? undefined,
        });
      }),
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
    planCreate: async (input) =>
      guarded(caller, 'mcp__hub__create_plan', async () =>
        createPlan(userId, v.parse(BoardPlanCreateSchema, input)),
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
