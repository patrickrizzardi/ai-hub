import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { CHILD_SESSION_META } from '../toolEvents';
import { failure, toolText } from './contract';
import { createdHeldText } from './pauseAgent';
import type { DispatchRequest, HubOps } from './contract';
import { HANDOFF_FIELD_MAX, parseHandoff } from '../../sessions/replacementHandoff';
import type { Handoff } from '../../sessions/replacementHandoff';
import { ATTACHMENTS_PER_MESSAGE } from '../../../../shared/validation/SessionFile';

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
  "Start one of your agents on a task, or send a message to an agent you already started. It answers at once with the agent's session id while the agent works on its own. Get the result with wait_for_agents, or carry on with other work: when the agent finishes and you are not waiting on it, the hub sends you its closing reply in a message marked <hub-message>.",
  "New agent: give agentId, projectId and text (list_agents shows the agents you may dispatch and their projects), or agentId and text with no projectId to start it with no project: it then works in a scratch folder of its own that is emptied after every run, so nothing it writes persists and it has no project's files to read. To continue an agent's session, give sessionId and text instead: only a session you started, while your seat still has a delegate line to its agent (any other answers 'No such session'); it runs in the project it is in now: the one it started in, unless an agent with the change_project tool has moved itself since. Continue the same session for follow-ups, corrections and more work on the same job: it keeps its memory of everything it did. Dispatch a fresh agent when that job is done or the agent's context has grown large: a fresh agent starts lean, so its text must hold everything it needs.",
  "A new agent is a different agent from the one a board card is assigned to, so it cannot see the card by default: when you send it for a card, give taskId, the card's number. The new agent then reads that card with read_task (and nothing else of the board that its own agent does not see). Never put a card number only in text and expect the agent to see it. taskId is refused with 'Card not found', and no agent is started, when the card is not one you see; it is refused together with sessionId (a session you continue keeps the card it was sent for); it does not assign the card or let the agent change it.",
  "Context size: the hub asks an agent to hand its work off to a fresh session of itself (hand_off) once per session, the first time its context grows large (the hub's context size setting), and never again in that session, however many times you send to it. When the hub setting is on, continuing a worker's session past the context limit is refused; a lead's continues. When a report comes from an agent whose context is large, it ends with a hub note giving its sessionId, its context size and the choice: send to that sessionId if the next job needs what it already holds, otherwise dispatch a fresh agent. A report from a run that was asked says so: an agent that handed off is retired and its work, the agents it dispatched included, now belongs to its successor (a wait or message to its id is refused, naming the successor), and one that replied instead gave a closing reply that is not necessarily the answer to your task, and the task may be unfinished.",
  "Where a new agent in a project works: without worktree, in the project's shared folder, which is read-only to every agent, so it can read the project but must create a git worktree of its own (worktree_create, if it has that tool) before it changes any file. With worktree, the hub first makes a git worktree for it on worktree.branch, from worktree.base or the project's default branch, the same way worktree_create does with the same refusals (the default, base or a protected branch, a branch another session's worktree is on, a name that clashes with an existing branch, a project not on the hub's repository yet), and the agent starts inside it, able to write at once; its first message says where it is. The worktree is the new agent's own, made only for a new agent in a project, never for a session you continue or an agent with no project; making it fetches from GitHub in a project on GitHub (in one whose GitHub repository is empty, the base is the hub's own main, first made as one empty commit, which the agent's first git_push publishes; see worktree_create), so the call answers once that is done. When it cannot be made the dispatch is refused with the reason and no agent is started. The agent commits, pushes or merges its work with the git tools it has; you get no access to its worktree. Several agents can work at once, each in a worktree of its own, on different branches. Agents that hand work to each other through files, one writing notes or results that another reads, must share a branch (push and pick it up) or work in the same project: agents with no project each get a scratch folder of their own, so the reader never sees the writer's files, and each folder is emptied when its run ends.",
  "Handing a worktree to a fresh agent: give replacesSessionId, the session of an agent you started that holds a git worktree, together with agentId, projectId and text. The new agent takes over that very worktree: the same folder and branch, uncommitted changes included, and with every untracked and ignored file kept, such as a build cache (a Rust target/) or installed dependencies (node_modules/), so it does not start from nothing. The old session loses the worktree at once: its next message runs in the project's read-only shared folder, so use this only when you are done with that session. The new agent's first message holds, in this order after your text: the note that it took over the worktree; the conversation of the old session (and of the sessions before it in its chain), word for word and in order, labelled by speaker (the messages the owner and its dispatcher sent it, including its first brief, and its own text replies; tool calls, tool results, thinking, images and messages from the hub or from agents it dispatched are left out); then your handoff. It is refused, and no agent is started, when the session is not one you started, is in another project than projectId, has a run going (wait for it or stop it first), or has no worktree, and when given together with worktree or sessionId, or with no projectId.",
  `A replacement also needs handoff, what the new agent must know that the worktree does not show: state, remaining and traps, each a non-empty text of up to ${HANDOFF_FIELD_MAX} characters. state is the branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, and each job the old session ran, with its result and where its output is, plus every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix, and anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for; remaining is the work left to do, including any job that has not run to its end (processes the old session started ended with its run), what the task is for and what proves it done, from the brief, quoting any owner's or dispatcher's words that decide it, needed only where it helps to point at them, because the new agent gets the old session's conversation word for word; traps are the pitfalls already hit or known. They reach the new agent's first message as three labelled sections after the conversation, which follows your text, kept as you wrote it. The conversation is read before the agent starts: when it cannot be read, the dispatch is refused and no agent is started. A replacement without handoff, or with a field that is missing, empty or over its limit, is refused naming the field (such as handoff.traps), and handoff is refused without replacesSessionId: a normal dispatch takes none.`,
  `Passing attachments: give attachmentIds, at most ${ATTACHMENTS_PER_MESSAGE} ids of images and files in your own session, to send them with this message. The hub copies each into the agent's session and delivers them in that turn exactly as if the owner had attached them: an image as an image, a PDF as a document, any other file as text. It works for a new agent and for a sessionId, so it is how you pass a file or image down; forward_file and forward_image send attachments back up, to the agent that dispatched you or to the owner's main chat; consult_agent, ask_agent and answer_agent take attachmentIds too, to pass them to a consultant, up with a question and down with an answer. An attachment's id is in the <attachments> block of the message that brought it to you (the owner's, or one an agent passed or forwarded to you). Only a message that carries an <attachments> block gives ids: an attachment that arrived in an older message has no id and must be sent to you again. An id is also in the answer of share_image or share_file for an image or file you shared. Only an attachment in your own session that a message carried can be passed, or an image or file you shared; an upload still waiting in the owner's composer, an id of another session, one that does not exist and one that is not a valid id are all refused, naming the id you gave, and no agent is started and nothing is sent. More than ${ATTACHMENTS_PER_MESSAGE} ids are refused. The agent gets its own copies, which stay in its chat when your session is deleted, and each shows in its <attachments> block with an id it can pass on in turn. attachmentIds follows the text rule of any call (text may be empty only for an approval, whose message then carries the attachments), and does not change who you may dispatch to: the target is checked as for any dispatch.`,
  "While you are held (pause_agent or stop_agent, or the owner's Pause, Stop, Pause all or Stop all), a new agent you dispatch is created held: its first message waits, it starts no run, and the answer says which holds hold it and what releases each: resume_agent for a lead's hold, the owner's Resume for his Pause or Stop on you, and Resume all for his Pause all or Stop all. It starts once every hold on it is released.",
  "A closing reply is the agent's own claim, and anything it started in the background stops when its run ends, so check what matters.",
  'Some agents send a back brief before they start: their report says so. Approve it with sessionId and approve: true (text optional); send text without approve to add to the task instead.',
  "Never pass your own session id, or the session of an agent above you: they are waiting on you. A call that would start a run is refused when the hub's limit on running agents, or the agent's own cap (list_agents shows it), is reached; a message to an agent already running counts toward neither. Wait for some to finish, then dispatch the rest.",
].join('\n\n');

// The wording agreed for the interrupt when it was built (git log --grep='interrupt on dispatch'),
// less its claim that a detached process keeps running: the confined hub ends every process of a
// stopped run (claude/confine.ts).
export const INTERRUPT_DESCRIPTION =
  "Only with sessionId. Stop the target's current step, then deliver this message. Use it only when the target's running work is no longer wanted: a long job that must be stopped or restarted, new information makes finishing the job pointless, or the target has only just started a long message or file write and the direction has changed (stopping early saves context). To add to the work, send without it: the message waits for the target's next step and the work is kept. An interrupt is not a clean undo: a command killed part-way can leave half-finished changes even though its result says the call was rejected. Text the target was still writing is discarded. The target is told it was interrupted; tell it what to check or undo.";

const inputSchema = {
  agentId: z.number().int().positive().optional().describe('The agent to start (new agent only)'),
  projectId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'The project it works in, one attached to that agent (by hand or through the org group its seat is in); leave it out to start the agent with no project (new agent only)',
    ),
  sessionId: z
    .string()
    .optional()
    .describe(
      'A session you dispatched earlier, to continue it (instead of agentId and projectId)',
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
          "The branch the new agent works on, as worktree_create takes it: a new one, or one already on GitHub (or in the hub's repository, for a project with no GitHub repository) to pick up, checked out as it is",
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
      "Only for a new agent with a projectId: start it in a git worktree of its own on this branch, made before its first step (see the description); left out, it starts in the project's read-only shared folder",
    ),
  replacesSessionId: z
    .string()
    .optional()
    .describe(
      'Only for a new agent with a projectId: a session you dispatched in that project, idle, with a git worktree; the new agent takes over its worktree, folder and branch as they are, and the old session loses it (see the description). Not with worktree or sessionId',
    ),
  taskId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Only for a new agent: the number of the board card you are sending it for (read_board lists them). The new agent's own session then sees that card, and only that card (not its dependencies, siblings or plan), so it can read_task it. Allowed only for a card you see yourself; any other number, including another owner's, is refused with 'Card not found', and no agent is started. It does not assign the card or let the agent change it. Left out, the new agent sees only what its own agent sees on the board. Not with sessionId: a session you continue keeps the card it was sent for",
    ),
  handoff: z
    .strictObject({
      state: z
        .string()
        .optional()
        .describe(
          `The branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, and each job run, with its result and where its output is. Every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix. Anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
        ),
      remaining: z
        .string()
        .optional()
        .describe(
          `The work left to do, including any job that has not run to its end, what the task is for and what proves it done, from the brief. Quote word for word any owner's or dispatcher's words that decide it only where it helps to point at them: the new agent gets the old session's conversation word for word. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
        ),
      traps: z
        .string()
        .optional()
        .describe(
          `The pitfalls already hit or known. Required, 1 to ${HANDOFF_FIELD_MAX} characters`,
        ),
    })
    .optional()
    .describe(
      "What the replacing agent must know, with replacesSessionId: required with it, refused without it (see the description). It is added to the new agent's first message; your text is kept as it is",
    ),
  attachmentIds: z
    .array(z.string().min(1).max(100))
    .max(ATTACHMENTS_PER_MESSAGE)
    .optional()
    .describe(
      `Ids of images and files in your own session to send with this message, at most ${ATTACHMENTS_PER_MESSAGE}: from the <attachments> block of the message that brought them to you, or from the answer of share_image or share_file. Each must be an attachment a message carried in your session, or an image or file you shared (see the description); any other id refuses the whole call. Left out or empty: nothing is passed`,
    ),
  interrupt: z.boolean().optional().describe(INTERRUPT_DESCRIPTION),
  approve: z
    .boolean()
    .optional()
    .describe(
      'Only with sessionId, for an agent whose back brief has reached you: true approves it and the agent starts the work, with your text if you give any',
    ),
};

type Input = { [K in keyof typeof inputSchema]: z.infer<(typeof inputSchema)[K]> };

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
}: Pick<Input, 'worktree' | 'replacesSessionId' | 'taskId'>): string | null => {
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
    const newOnly = newAgentOnlyRefusal({ worktree, replacesSessionId, taskId });
    if (newOnly !== null) return newOnly;
    if (handoff !== undefined) return HANDOFF_ONLY_WITH_REPLACEMENT;
    return { sessionId, text, interrupt, approve, ...passed };
  }
  if (agentId === undefined) {
    return 'a new agent needs an agentId; to continue one, give its sessionId.';
  }
  if (interrupt) return 'interrupt needs the sessionId of a running agent.';
  if (approve) return 'approve needs the sessionId of the agent whose back brief you approve.';
  if (worktree !== undefined && projectId === undefined) {
    return 'worktree needs a projectId: an agent with no project has no repository to make one in.';
  }
  const replacement = replacementOf({ projectId, worktree, replacesSessionId, handoff });
  if (typeof replacement === 'string') return replacement;
  return {
    agentId,
    projectId: projectId ?? null,
    text,
    ...(worktree === undefined ? {} : { worktree }),
    ...replacement,
    ...(taskId === undefined ? {} : { taskId }),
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
