/*
 * The agents group's shared text, part 1 (tool picker category hub: dispatch_agent, consult_agent,
 * ask_agent, answer_agent, hand_off), said once here and not in each tool's description
 * (tools/dispatchAgent.ts, consultAgent.ts, askAgent.ts, handOff.ts). Every section's `tools` list
 * names the tools the sentences are true of and keys the section (toolBlocks.ts). The other agent
 * tools (status, waits, kill, stop, pause, resume, list_agents, view_org) join in a later batch,
 * each only into a section its own text is true for.
 */
import { HANDOFF_FIELD_MAX } from '../../sessions/replacementHandoff';
import type { ToolBlock } from './toolBlocks';

// The paragraphs read "Each of <tools>: <text>" in the prompt, so each begins as a sentence about
// one tool.
const ATTACHMENTS = `attachmentIds sends images and files of your own session with the message. The hub copies each into the receiver's session and delivers it in that turn as if the owner had attached it: an image as an image, a PDF as a document, any other file as text, never as a file on disk. Only an attachment a message carried into your session, or an image or file you shared, can be passed; a message without an <attachments> block gives no ids, so an attachment that arrived in an older message must be sent to you again. Any other id (a waiting upload, another session's or user's, one that does not exist, a malformed one) refuses the whole call, naming the id, and leaves everything as it was. The receiver's copies are its own and outlive your session; each shows in its <attachments> block with an id it can pass on.`;

const WHOLE_TEXT = `The receiver never sees your conversation: your text and attachments are all it gets, so put in them everything it needs, such as the facts, file contents and decisions the work depends on.`;

const NEW_AGENT_RUN = `The call answers at once with the session id while the agent works on its own. Get the result with wait_for_agents, or carry on: when the agent finishes and you are not waiting on it, the hub sends its closing reply in a <hub-message>. Anything it started in the background stops when its run ends. A call that would start a run is refused when the hub's limit on running agents or the agent's own cap is reached; a message to an agent that is already running counts toward neither. While you are held (pause_agent, stop_agent, or the owner's Pause, Stop, Pause all or Stop all), a new agent is created held: its first message waits, and the answer says which holds hold it and what releases each.`;

const CONTEXT_AND_SUCCESSOR = `Once per session, the first time its context grows large (the hub's context size setting), the hub asks the session to hand its work off to a fresh session of itself with hand_off, and never again in that session. A session that handed off is retired: what it owned, the agents it dispatched included, now belongs to its successor, and a message or wait aimed at its id is refused naming the successor.`;

const TAKEOVER = `A session that takes over another's work (a replacement from dispatch_agent, a successor from hand_off) gets a first message that holds, in order: a note that it took over the worktree (if any); the replaced session's conversation (and that of the sessions before it in its chain), word for word and in order, labelled by speaker (the messages the owner and its dispatcher sent it and its own text replies; tool calls, tool results, thinking, images and messages from the hub or from agents it dispatched are left out); then the handoff. The conversation is read before anything starts: when it cannot be read, the call is refused and nothing is started.`;

const HANDOFF_FIELDS = `A handoff is state, remaining and traps: what the successor needs that the conversation and worktree do not show. Each is required, non-empty and at most ${HANDOFF_FIELD_MAX} characters; a field that is missing, empty or too long refuses the call, naming it (such as handoff.traps). state: the branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, each job run with its result and where its output is, every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix, and anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for. remaining: the work left to do, including any job that has not run to its end, what the task is for and what proves it done, from the brief; quote deciding words only where it helps to point at them, because the conversation travels word for word. traps: the pitfalls already hit or known. Leave out what the card, the plan or git already hold.`;

export const agentsBlock: ToolBlock = {
  id: 'agentTools',
  version: 1,
  sections: [
    // the four tools that send a message to another agent
    {
      tools: ['dispatch_agent', 'consult_agent', 'ask_agent', 'answer_agent'],
      text: ATTACHMENTS,
    },
    {
      tools: ['dispatch_agent', 'consult_agent', 'ask_agent', 'answer_agent'],
      text: WHOLE_TEXT,
    },
    // the two that start a run of another agent and hand back its session id
    {
      tools: ['dispatch_agent', 'consult_agent'],
      text: NEW_AGENT_RUN,
    },
    // what the context-size nudge and a hand-off do to the session and its id
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: CONTEXT_AND_SUCCESSOR,
    },
    // what the session that takes over reads first
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: TAKEOVER,
    },
    // the three fields a replacement dispatch and a hand-off both take
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: HANDOFF_FIELDS,
    },
  ],
};
