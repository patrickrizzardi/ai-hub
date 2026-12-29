import * as v from 'valibot';
import { BoardError } from '../board/errors';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { issuesText } from '../validation/issueText';
import {
  answerQuestion,
  abandonSession,
  deferQuestion,
  listSessions,
  PlanningError,
  readSession,
  revisitQuestion,
  startSession,
} from '../planning/sessions';
import { reviseParent } from '../planning/revise';
import { cancelPlanAs, editPlanAs, readCancelledPlans } from '../board/agentPlans';
import { planPageText } from '../claude/tools/planEdit';
import type { HubToolLimits } from '../claude/tools/settings';
import { stillGranted } from './hubGrant';
import { planChat } from './planChat';
import { refuseWhileHeld } from './questionHold';

/*
 * The hub operations behind the planning tools (claude/tools/planning.ts), bound to the calling
 * session's user, agent and session: the identity comes from the run, never from the tool's
 * arguments, and a planning session is the caller's agent's own (planning/sessions.ts). Each tool
 * is granted by attaching it to the agent and every call checks the grant again first (hubGrant.ts).
 * plan_answer asks the owner in the session's chat before the card (planChat.ts); the other tools
 * only read the answer. A refused answer is not an error here: it comes back in the step, with the session as it stands.
 * A session that is not the caller's, or a card the board refuses, reaches the agent as the tool's
 * error. edit_plan, archive_plan and read_cancelled_plans (board/agentPlans.ts) are here too; a
 * stale edit's refusal carries the current plan whole, for the agent to merge.
 */

type Caller = HubCaller & { agentId: number };

const asToolError = (error: unknown): unknown => {
  if (error instanceof BoardError && error.current !== undefined && 'paragraphs' in error.current) {
    return new HubToolError(`${error.message}. Current plan:
${planPageText(error.current)}`);
  }
  if (error instanceof PlanningError || error instanceof BoardError) {
    return new HubToolError(error.message);
  }
  if (error instanceof v.ValiError) return new HubToolError(issuesText(error.issues));
  return error;
};

const guarded = async <T>(
  caller: Caller,
  tool: Parameters<typeof stillGranted>[1],
  work: () => Promise<T>,
): Promise<T> => {
  await stillGranted(caller, tool);
  try {
    return await work();
  } catch (error) {
    throw asToolError(error);
  }
};

export const planOps = (
  caller: Caller,
  limits: HubToolLimits,
): Pick<
  HubOps,
  | 'planStart'
  | 'planAnswer'
  | 'planDefer'
  | 'planRevisit'
  | 'planAbandon'
  | 'planStatus'
  | 'planReviseParent'
  | 'planList'
  | 'planEdit'
  | 'planArchive'
  | 'plansCancelled'
> => ({
  planStart: async (line) =>
    guarded(caller, 'mcp__hub__plan_start', async () => startSession(caller, line)),
  planAnswer: async ({ planSessionId, questionKey, answer }, signal) =>
    guarded(caller, 'mcp__hub__plan_answer', async () => {
      refuseWhileHeld(caller.sessionId);
      return answerQuestion(
        { ...caller, chat: planChat(caller, limits, signal) },
        planSessionId,
        questionKey,
        answer,
      );
    }),
  planDefer: async ({ planSessionId, questionKey }) =>
    guarded(caller, 'mcp__hub__plan_defer', async () =>
      deferQuestion(caller, planSessionId, questionKey),
    ),
  planRevisit: async ({ planSessionId, questionKey }) =>
    guarded(caller, 'mcp__hub__plan_revisit', async () =>
      revisitQuestion(caller, planSessionId, questionKey),
    ),
  planAbandon: async ({ planSessionId, reason }) =>
    guarded(caller, 'mcp__hub__plan_abandon', async () =>
      abandonSession(caller, planSessionId, reason),
    ),
  planStatus: async (planSessionId) =>
    guarded(caller, 'mcp__hub__plan_status', async () => readSession(caller, planSessionId)),
  planReviseParent: async (request) =>
    guarded(caller, 'mcp__hub__plan_revise_parent', async () => reviseParent(caller, request)),
  planList: async () => guarded(caller, 'mcp__hub__plan_status', async () => listSessions(caller)),
  planEdit: async ({ planId, fields }) =>
    guarded(caller, 'mcp__hub__edit_plan', async () =>
      editPlanAs(caller.userId, caller.agentId, planId, fields),
    ),
  planArchive: async ({ planId, reason }) =>
    guarded(caller, 'mcp__hub__archive_plan', async () =>
      cancelPlanAs(caller.userId, caller.agentId, planId, reason),
    ),
  plansCancelled: async (filter) =>
    guarded(caller, 'mcp__hub__read_cancelled_plans', async () =>
      readCancelledPlans(caller.userId, filter),
    ),
});
