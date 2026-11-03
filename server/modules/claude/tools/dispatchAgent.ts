import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { CHILD_SESSION_META } from '../toolEvents';
import { failure, toolText } from './contract';
import type { DispatchRequest, HubOps } from './contract';

/*
 * dispatch_agent: start an agent on a task in one of its projects, or with no project (no projectId:
 * the session is stored noProject and works in a scratch folder of its own), or send a message to a
 * session the caller already dispatched (sessions/dispatch.ts, all paths, the interrupt included). It
 * answers as soon as the message is handed over, with the session id and nothing else, so the model
 * cannot take the answer for a result (the same id rides along in the result's `_meta` for the hub's
 * transcript, toolEvents.ts); results come from wait_for_agents or as a hub message when
 * the run ends (sessions/reports.ts). `approve` answers a back brief (sessions/hubOps.ts); only an
 * approval may have empty text. `taskId` names the queued card a new agent works, so a back brief
 * line starts it in accept mode and its accept carries the backbrief (board/backbrief.ts).
 *
 * Not marked read-only: the CLI runs two calls of it from one message one after another. Each
 * answers within seconds, and the agents themselves run side by side either way.
 */

export const DISPATCH_AGENT_DESCRIPTION = [
  "Start one of your agents on a task, or send a message to an agent you already started. It answers at once with the agent's session id while the agent works on its own. Get the result with wait_for_agents, or carry on with other work: when the agent finishes and you are not waiting on it, the hub sends you its closing reply in a message marked <hub-message>.",
  "New agent: give agentId, projectId and text (list_agents shows the agents you may dispatch and their projects), or agentId and text with no projectId to start it with no project: it then works in a scratch folder of its own that is emptied after every run, so nothing it writes persists and it has no project's files to read. To continue an agent's session, give sessionId and text instead: only a session you started, while your seat still has a delegate line to its agent (any other answers 'No such session'); it runs in the project it is in now: the one it started in, unless an agent with the change_project tool has moved itself since. Continue the same session for follow-ups, corrections and more work on the same job: it keeps its memory of everything it did. Dispatch a fresh agent when that job is done or the agent's context has grown large: a fresh agent starts lean, so its text must hold everything it needs.",
  "Context size: the hub asks an agent to stop and reply with a short checklist once per session, the first time its context grows large (the hub's context size setting), and never again in that session, however many times you send to it. When a report comes from an agent whose context is large, it ends with a hub note giving its sessionId, its context size and the choice: send to that sessionId if the next job needs what it already holds, otherwise dispatch a fresh agent. A report that is the reply to that request says so: its closing reply is then the checklist and not necessarily the answer to your task, and the task may be unfinished.",
  "Several agents can work at once. Agents in different projects can always run in parallel. Two agents in the same project share one folder and one git checkout (files, index, branch), so run them in parallel only when their work does not overlap: never the same files, never git commands that change state (add, commit, checkout, branch) at the same time. Otherwise dispatch them one after another. Agents that hand work to each other through files, one writing notes or results that another reads, must all be dispatched in the same project: agents with no project each get a scratch folder of their own, so the reader never sees the writer's files, and each folder is emptied when its run ends.",
  "A closing reply is the agent's own claim, and anything it started in the background stops when its run ends, so check what matters.",
  'Some agents send a back brief before they start: their report says so. Approve it with sessionId and approve: true (text optional); send text without approve to add to the task instead.',
  "Card work: when the job is a queued task board card assigned to the agent, give its taskId with agentId and name the card in your text. No back brief session starts, because its accept_task carries the backbrief instead: it waits for you when the line asks for a back brief, the card is high-risk or the agent lists ambiguities, and you are woken to approve it (move the card to inProgress), cancel it (move it to cancelled) or reject it (any other move, with a reason). On a line that asks for a back brief the agent starts able to run only Read, Grep, Glob, read_task and accept_task, and its tools run once you approve; elsewhere it is held the same way only while its accept waits. approve on dispatch_agent does not answer a card's backbrief. Refused when the card is not one you can see, not queued, or not assigned to that agent. Without taskId, dispatch is as above.",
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
      'The project it works in, one attached to that agent; leave it out to start the agent with no project (new agent only)',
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
  interrupt: z.boolean().optional().describe(INTERRUPT_DESCRIPTION),
  taskId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'New agent only: a queued task board card assigned to that agent, which is its work; its accept carries the backbrief, so no back brief session is started (on a line that asks for one, the agent can only read and accept until you approve its backbrief)',
    ),
  approve: z
    .boolean()
    .optional()
    .describe(
      'Only with sessionId, for an agent whose back brief has reached you: true approves it and the agent starts the work, with your text if you give any',
    ),
};

type Input = { [K in keyof typeof inputSchema]: z.infer<(typeof inputSchema)[K]> };

// The one request the input describes, or why it describes none.
const requestOf = ({
  agentId,
  projectId,
  sessionId,
  text,
  taskId,
  interrupt = false,
  approve = false,
}: Input): DispatchRequest | string => {
  if (text === '' && !(approve && sessionId !== undefined)) {
    return 'text is empty; only an approval (sessionId and approve: true) may leave it empty.';
  }
  if (sessionId !== undefined) {
    if (agentId !== undefined || projectId !== undefined) {
      return 'give either agentId, with or without projectId (a new agent), or sessionId (an agent you started), not both.';
    }
    if (taskId !== undefined) return 'taskId goes only with agentId, for a new agent.';
    return { sessionId, text, interrupt, approve };
  }
  if (agentId === undefined) {
    return 'a new agent needs an agentId; to continue one, give its sessionId.';
  }
  if (interrupt) return 'interrupt needs the sessionId of a running agent.';
  if (approve) return 'approve needs the sessionId of the agent whose back brief you approve.';
  return { agentId, projectId: projectId ?? null, text, taskId: taskId ?? null };
};

export const dispatchAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('dispatch_agent', DISPATCH_AGENT_DESCRIPTION, inputSchema, async (input) => {
    const request = requestOf(input);
    if (typeof request === 'string') return toolText(`Dispatch refused: ${request}`, true);
    try {
      const { sessionId } = await ops.dispatch(request);
      // a session sent more work that holds a card is watched by its dispatcher (board/watches.ts)
      if ('sessionId' in request) await ops.watchHeld(sessionId);
      // _meta is for the hub, never sent to the model: the session a reloaded transcript names as
      // this call's child (claude/toolEvents.ts)
      return { ...toolText(`sessionId: ${sessionId}`), _meta: { [CHILD_SESSION_META]: sessionId } };
    } catch (error) {
      return failure('Dispatch refused', error);
    }
  });
