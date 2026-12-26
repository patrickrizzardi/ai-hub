import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { CHILD_SESSION_META } from '../toolEvents';
import { failure, toolText } from './contract';
import { createdHeldText } from './pauseAgent';
import type { DispatchRequest, HubOps } from './contract';
import { parseHandoff } from '../../sessions/replacementHandoff';
import type { Handoff } from '../../sessions/replacementHandoff';
import { attachmentIdsField } from './attachmentIds';
import { handoffFieldSchemas } from './handOff';
import {
  BRIEF_ONLY_FOR_NEW_WORK,
  briefFieldSchemas,
  briefMessageText,
  parseBrief,
} from './briefFields';

/*
 * dispatch_agent: start an agent on a task in one of its projects, or with no project (no projectId:
 * the session is stored noProject and works in a scratch folder of its own), or send a message to a
 * session the caller already dispatched (sessions/dispatch.ts, all paths, the interrupt included). It
 * answers as soon as the message is handed over, with the session id and nothing else, so the model
 * cannot take the answer for a result (the same id rides along in the result's `_meta` for the hub's
 * transcript, toolEvents.ts); results come from wait_for_agents or as a hub message when
 * the run ends (sessions/reports.ts). `approve` answers a back brief (sessions/hubOps.ts); only an
 * approval may have empty text. `worktree` starts a new agent in a project in a git worktree of its
 * own, made before its first step (sessions/dispatch.ts makeChildWorktree). `replacesSessionId`
 * starts a new agent in the worktree of an idle session the caller dispatched, the same folder and
 * branch with its untracked and ignored files, which the old session loses (sessions/worktreeHandoff.ts).
 * `handoff` (state, remaining, traps) goes with it and only with it: required for a replacement,
 * refused otherwise, checked the way plan_answer checks its text fields (sessions/replacementHandoff.ts)
 * and added to the new session's first message (sessions/childStart.ts), after the replaced session's
 * conversation (sessions/handOffConversation.ts, the same text a hand-off carries).
 *
 * `attachmentIds` passes images and files of the caller's own session on with the message, for a new
 * agent and for a continued one (images/pass.ts, sessions/dispatch.ts).
 *
 * Not marked read-only: the CLI runs two calls of it from one message one after another. Each
 * answers within seconds, and the agents themselves run side by side either way.
 */

export const DISPATCH_AGENT_DESCRIPTION = [
  'Starts one of your agents on a task, or sends a message to an agent you started.',
  "New agent: agentId, text, taskId (the card it is sent for; a new agent without one is refused, so file the card with create_task or pick an existing one first), intent and facts, with projectId for one of the agent's projects (list_agents shows the agents you may dispatch, their projects and caps). With no projectId the agent has no project: it works in a scratch folder of its own, emptied after every run, so nothing it writes persists, no other agent sees it, and it has no project files to read.",
  'A replacement takes no intent or facts. On a delegate line with the back brief switch on, the hub itself asks the agent for its plan, so a text that asks for a back brief is refused: leave the design and its questions to the agent.',
  "Continue: sessionId and text instead. Only a session you started, while your seat still has a delegate line to its agent (any other: 'No such session'). It keeps its memory of earlier work and runs in the project it is in now (change_project may have moved it). With the hub's refuse-at-context-limit setting on, a worker's session past the context limit refuses the message and says what to do; a lead's continues.",
  "Where a new agent in a project works: without worktree, in the project's shared folder, which is read-only; it must make a git worktree of its own (worktree_create) before it changes a file. With worktree, the hub first makes a worktree for it, with worktree_create's refusals, and the agent starts inside it, able to write; the call answers once it is made, and is refused with no agent started when it cannot be. You get no access to the agent's worktree. Agents that hand each other files must share a branch (push and pick it up) or work in the same project: no-project agents never see each other's files.",
  "Replacing a worktree: replacesSessionId with agentId, projectId, text and handoff. The new agent takes over that session's worktree: the same folder and branch, uncommitted changes included, with every untracked and ignored file kept, such as a Rust target/ or node_modules/. The old session loses it at once (its next message runs in the read-only shared folder). Your text comes first in the new agent's first message. Refused, with no agent started, when the session is not one you started, is in another project than projectId, has a run going (wait for it or stop it first), has no worktree, or its worktree is being removed or gone.",
  'Never pass your own session id or that of an agent above you: they are waiting on you, and the call is refused. Anything an agent started in the background stops when its run ends.',
].join('\n\n');

// The wording agreed for the interrupt when it was built (git log --grep='interrupt on dispatch'),
// less its claim that a detached process keeps running: the confined hub ends every process of a
// stopped run (claude/confine.ts).
export const INTERRUPT_DESCRIPTION =
  "Only with sessionId. Stops the target's current step, then delivers this message; text the target was still writing is discarded, and it is told it was interrupted. Use it when the target's running work is no longer wanted. Without it the message waits for the target's next step and the work is kept. A command killed part-way can leave half-finished changes even though its result says the call was rejected.";

const inputSchema = {
  agentId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The agent to start, from list_agents (new agent only); one your seat has no delegate line to is refused, naming those you may dispatch',
    ),
  projectId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The project it works in, one attached to that agent, from list_agents (new agent only); left out: no project',
    ),
  sessionId: z
    .string()
    .optional()
    .describe(
      'The session id an earlier dispatch_agent call answered, to continue that session (instead of agentId and projectId)',
    ),
  text: z
    .string()
    .max(100_000)
    .describe('The message to the agent; may be empty only with approve'),
  worktree: z
    .object({
      branch: z
        .string()
        .min(1)
        .max(200)
        .describe(
          "The branch the new agent works on: a new one, or one already on GitHub (in the hub's repository, for a project with no GitHub repository) to pick up, checked out as it is",
        ),
      base: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "The branch to start a new branch from; left out, the project's default branch, the only base a project with no GitHub repository takes",
        ),
    })
    .optional()
    .describe(
      "Only for a new agent with a projectId: start it in a git worktree of its own on this branch; left out, it starts in the project's read-only shared folder",
    ),
  replacesSessionId: z
    .string()
    .optional()
    .describe(
      'Only for a new agent with a projectId: the session id of an idle session you dispatched in that project that holds a git worktree, as an earlier dispatch_agent call answered it. Not with worktree or sessionId',
    ),
  taskId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Required for a new agent (refused without it, and no agent is started), including a replacement; not with sessionId, where a continued session keeps the card it was sent for. The number of the board card you send it for (read_board lists them, create_task files one). The new agent is not the card's assignee; it can read_task that card, and only that card (not its dependencies, siblings or plan), and cannot change it. Refused with 'Card not found', and no agent is started, for a card you do not see",
    ),
  ...briefFieldSchemas,
  handoff: z
    .strictObject(handoffFieldSchemas)
    .optional()
    .describe('With replacesSessionId only: required with it, refused without it'),
  attachmentIds: attachmentIdsField(),
  interrupt: z.boolean().optional().describe(INTERRUPT_DESCRIPTION),
  approve: z
    .boolean()
    .optional()
    .describe(
      'Only with sessionId, for an agent whose back brief has reached you: true approves it and the agent starts the work, with your text if you give any. Refused when the agent is not waiting for an approval or is still writing its back brief',
    ),
};

type Input = { [K in keyof typeof inputSchema]: z.infer<(typeof inputSchema)[K]> };

const NEW_AGENT_NEEDS_CARD =
  "a new agent needs a card: pass taskId. File one with create_task, or pick an existing card from read_board that is this agent's work. A throwaway card made only to satisfy this, or one catch-all card reused for unrelated work, doesn't count: the card is the agent's task, so make it say what the agent is to do.";

const HANDOFF_ONLY_WITH_REPLACEMENT =
  'handoff is only for a replacement (with replacesSessionId): a normal dispatch takes none, so put what the agent needs in text.';

// What a new agent's replacesSessionId and handoff add to its request, or why they cannot go with
// the rest of its input. A replacement needs a handoff and nothing else takes one.
const replacementOf = ({
  projectId,
  worktree,
  replacesSessionId,
  handoff,
}: Pick<Input, 'projectId' | 'worktree' | 'replacesSessionId' | 'handoff'>):
  { replacesSessionId?: string; handoff?: Handoff } | string => {
  if (replacesSessionId === undefined) {
    return handoff === undefined ? {} : HANDOFF_ONLY_WITH_REPLACEMENT;
  }
  if (projectId === undefined) {
    return 'replacesSessionId needs a projectId: an agent with no project has no worktree to take over.';
  }
  if (worktree !== undefined) {
    return 'give either worktree (a new worktree) or replacesSessionId (the worktree of a session it replaces), not both.';
  }
  const checked = parseHandoff(handoff);
  return 'refused' in checked ? checked.refused : { replacesSessionId, handoff: checked.handoff };
};

// Why a field that only a new agent takes cannot go with a sessionId, or null.
const newAgentOnlyRefusal = ({
  worktree,
  replacesSessionId,
  taskId,
  intent,
  facts,
}: Pick<Input, 'worktree' | 'replacesSessionId' | 'taskId' | 'intent' | 'facts'>):
  string | null => {
  if (intent !== undefined || facts !== undefined) return BRIEF_ONLY_FOR_NEW_WORK;
  if (worktree !== undefined) {
    return 'worktree is only for a new agent; a session you continue keeps the folder it works in.';
  }
  if (replacesSessionId !== undefined) {
    return 'replacesSessionId is only for a new agent; a session you continue keeps the folder it works in.';
  }
  if (taskId !== undefined) {
    return 'taskId is only for a new agent; a session you continue keeps the card it was sent for.';
  }
  return null;
};

const briefOf = ({
  replacesSessionId,
  intent,
  facts,
}: Pick<Input, 'replacesSessionId' | 'intent' | 'facts'>): { statedBrief?: string } | string => {
  if (replacesSessionId !== undefined) {
    return intent === undefined && facts === undefined ? {} : BRIEF_ONLY_FOR_NEW_WORK;
  }
  const checked = parseBrief({ intent, facts });
  return 'refused' in checked ? checked.refused : { statedBrief: briefMessageText(checked.brief) };
};

const extrasOf = (
  input: Pick<
    Input,
    'projectId' | 'worktree' | 'replacesSessionId' | 'handoff' | 'intent' | 'facts'
  >,
): ReturnType<typeof replacementOf> & ReturnType<typeof briefOf> => {
  const replacement = replacementOf(input);
  if (typeof replacement === 'string') return replacement;
  const briefed = briefOf(input);
  return typeof briefed === 'string' ? briefed : { ...replacement, ...briefed };
};

// The request's attachmentIds, or nothing when it gives none.
const passedIds = (attachmentIds: Array<string> | undefined): { attachmentIds?: Array<string> } =>
  attachmentIds === undefined || attachmentIds.length === 0 ? {} : { attachmentIds };

// The one request the input describes, or why it describes none.
const requestOf = ({
  agentId,
  projectId,
  sessionId,
  text,
  worktree,
  replacesSessionId,
  taskId,
  handoff,
  intent,
  facts,
  attachmentIds,
  interrupt = false,
  approve = false,
}: Input): DispatchRequest | string => {
  const passed = passedIds(attachmentIds);
  if (text === '' && !(approve && sessionId !== undefined)) {
    return 'text is empty; only an approval (sessionId and approve: true) may leave it empty.';
  }
  if (sessionId !== undefined) {
    if (agentId !== undefined || projectId !== undefined) {
      return 'give either agentId, with or without projectId (a new agent), or sessionId (an agent you started), not both.';
    }
    const newOnly = newAgentOnlyRefusal({ worktree, replacesSessionId, taskId, intent, facts });
    if (newOnly !== null) return newOnly;
    if (handoff !== undefined) return HANDOFF_ONLY_WITH_REPLACEMENT;
    return { sessionId, text, interrupt, approve, ...passed };
  }
  if (agentId === undefined) {
    return 'a new agent needs an agentId; to continue one, give its sessionId.';
  }
  if (taskId === undefined) return NEW_AGENT_NEEDS_CARD;
  if (interrupt) return 'interrupt needs the sessionId of a running agent.';
  if (approve) return 'approve needs the sessionId of the agent whose back brief you approve.';
  if (worktree !== undefined && projectId === undefined) {
    return 'worktree needs a projectId: an agent with no project has no repository to make one in.';
  }
  const extras = extrasOf({ projectId, worktree, replacesSessionId, handoff, intent, facts });
  if (typeof extras === 'string') return extras;
  return {
    agentId,
    projectId: projectId ?? null,
    text,
    ...(worktree === undefined ? {} : { worktree }),
    ...extras,
    taskId,
    ...passed,
  };
};

export const dispatchAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('dispatch_agent', DISPATCH_AGENT_DESCRIPTION, inputSchema, async (input) => {
    const request = requestOf(input);
    if (typeof request === 'string') return toolText(`Dispatch refused: ${request}`, true);
    try {
      const { sessionId, held } = await ops.dispatch(request);
      // a session sent more work that holds a card is watched by its dispatcher (board/watches.ts)
      if ('sessionId' in request) await ops.watchHeld(sessionId);
      // _meta is for the hub, never sent to the model: the session a reloaded transcript names as
      // this call's child (claude/toolEvents.ts)
      return {
        ...toolText(`sessionId: ${sessionId}${held === null ? '' : createdHeldText(held)}`),
        _meta: { [CHILD_SESSION_META]: sessionId },
      };
    } catch (error) {
      return failure('Dispatch refused', error);
    }
  });
