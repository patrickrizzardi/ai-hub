import { FACT_SOURCE_FORMS } from '../tools/briefFields';
import { CARRIED_CONVERSATION_TOKENS, HANDOFF_FIELD_MAX } from '../../sessions/replacementHandoff';
import type { ToolBlock } from './toolBlocks';

const ATTACHMENTS = `attachmentIds sends images and files of your own session with the message; left out or empty, nothing is passed. Each id comes from the <attachments> block of the message that brought it to you, or from the answer of share_image or share_file. The hub copies each into the receiver's session and delivers it in that turn as if the owner had attached it: an image as an image, a PDF as a document, any other file as text, never as a file on disk. A message without an <attachments> block gives no ids, so an attachment that arrived in an older message must be sent to you again. An id from any other source (a waiting upload, another session's or user's, one that does not exist, a malformed one) refuses the whole call, naming the id, and leaves everything as it was. The receiver's copies are its own and outlive your session; each shows in its <attachments> block with an id it can pass on.`;

const WHOLE_TEXT = `The receiver never sees your conversation: your text and attachments are all it gets.`;

const NEW_AGENT_RUN = `The call answers at once with the session id while the agent works on its own. Get the result with wait_for_agents, or carry on: when the agent finishes and you are not waiting on it, the hub sends its closing reply in a <hub-message>. A call that would start a run is refused when the hub's limit on running agents or the agent's own cap is reached; a message to an agent that is already running counts toward neither. While you are held (pause_agent, stop_agent, or the owner's Pause, Stop, Pause all or Stop all), a new agent is created held: its first message waits, and the answer says which holds hold it and what releases each.`;

const CONTEXT_NOTE = `Once per session, the first time its context grows large (the hub's context size setting), the hub asks the session to hand its work off to a fresh session of itself with hand_off, and never again in that session.`;

const HANDED_OFF = `A session that handed off is retired and its work, the agents it dispatched included, belongs to its successor: a message or wait aimed at its id is refused naming the successor.`;

const TAKEOVER = `A session that takes over another's work (a replacement from dispatch_agent, a successor from hand_off) gets a first message that holds, in order: a note that it took over the worktree (if any); the replaced session's conversation (and that of the sessions before it in its chain), word for word and in order, only the newest ${CARRIED_CONVERSATION_TOKENS.toLocaleString('en-US')} tokens of it, with one line saying how many earlier messages were left out, labelled by speaker (the messages the owner and its dispatcher sent it and its own text replies; tool calls, tool results, thinking, images and messages from the hub or from agents it dispatched are left out); then the handoff. The conversation is read before anything starts: when it cannot be read, the call is refused and nothing is started.`;

const HANDOFF_FIELDS = `A handoff is state, remaining and traps: what the successor needs that the conversation and worktree do not show. Each is required, non-empty and at most ${HANDOFF_FIELD_MAX} characters; a field that is missing, empty or too long refuses the call, naming it (such as handoff.traps). state: the branch, the head SHA, whether it is pushed, the uncommitted work, what is verified and what is not, each job run with its result and where its output is, every id in full (artifacts, cards, sessions, commits, change requests), never a shortened prefix, and anything waiting on someone else (the owner's approvals, questions to the lead, other agents' work), each with its id and what it waits for. remaining: the work left to do, including any job that has not run to its end, what the task is for and what proves it done, from the brief. traps: the pitfalls already hit or known.`;

const BRIEF_FIELDS = `New work states its intent and facts, and a call without them is refused with an example, starting nothing. intent is {quote, source}: the outcome wanted, quoted from the owner's words or from your own brief, and whose words they are and where. facts is a list of {claim, source}, at least one: what the work relies on, each source being ${FACT_SOURCE_FORMS}. A new agent in dispatch_agent receives them in its first message after your text; create_task writes them, with kind, at the end of the card's notes, which the agent that works the card reads. A source is checked for its form, not its truth: state only what you have seen.`;

const BELOW_SIGHT = `It may be given the sessionId of any agent below the ones you dispatched, at any depth, to look at it; a session outside your dispatch tree answers "No such session". Seeing a session gives you no right to send to, kill, stop or pause it. Open questions from agents you dispatched (ask_agent) are listed first; answer each with answer_agent.`;

const REPORT_SHAPE = `Its answer gives the agent's report: how the run ended (finished, failed, stopped, interrupted, stalled), how long it ran, the tokens it used and its closing reply, followed by a hub note when the agent's context is large. A failed run says why, as a kind and a short reason, for example FAILED (overloaded: API overloaded (529)). The kinds are overloaded, rate_limit, auth, context_overflow, max_turns (the owner's Max turns setting), api_error, tool_error, crash, restart, no_result, service and unknown; a stalled run says stall. A service failure means a database or other service the project attaches did not start or could not be used, so the agent never ran: its reason names the service and ends with the last lines of the service's log.`;

const REACH = `It acts on an agent you dispatched or consulted while your org line to it stands (any other id answers "No such session") and goes down the tree, at any depth: to the agents it dispatched, the ones those dispatched, and so on.`;

const ENDED_RUNS = `A run it ends does not report to the agent above it, so a session ended under a dispatcher never wakes it. A command running at that moment is killed part-way and may leave half-finished changes. To change an agent's direction instead, send a new message with dispatch_agent and interrupt.`;

const HELD_AGENT = `A held agent takes no new message: what is sent to it meanwhile, yours and the hub's, waits in order, through a hub restart too, and starts one run when the hold is released. A hold the owner set (the owner's Pause, Stop, Pause all or Stop all) is never released by you: the messages keep waiting until the owner releases it. A hold set by a lead (pause_agent or stop_agent) is released by resume_agent, or by the owner's Resume all.`;

const HELD_BELOW = `Its answer lists the agent and each agent below it that this call held. An agent below that already carries your hold is left as it was and not listed: it stays held on its own, and resuming the agent you held does not resume it. An agent that a held agent dispatches or consults while it finishes is created held too and starts when the hold on its dispatcher is released. Resume with resume_agent on the agent you held: it also resumes the agents below it that this hold held.`;

const HOLD_ENDS_WAIT = `A pause or stop on an agent, from a lead, the owner or Pause all, ends any wait_for_agents or wait_for_checks that held agent is in at once, with a normal answer: what it had so far and a last line saying the wait ended early because it was held. A wait the held agent begins answers the same way. Nothing is lost: a result not yet given reaches the held agent in a later wait or as a <hub-message>, once it is resumed. For wait_for_agents the held agent is you.`;

export const agentsBlock: ToolBlock = {
  id: 'agentTools',
  version: 7,
  sections: [
    {
      tools: ['dispatch_agent', 'consult_agent', 'ask_agent', 'answer_agent'],
      text: ATTACHMENTS,
    },
    {
      tools: ['dispatch_agent', 'consult_agent', 'ask_agent', 'answer_agent'],
      text: WHOLE_TEXT,
    },
    {
      tools: ['dispatch_agent', 'consult_agent'],
      text: NEW_AGENT_RUN,
    },
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: CONTEXT_NOTE,
    },
    {
      tools: ['dispatch_agent', 'hand_off', 'wait_for_agents'],
      text: HANDED_OFF,
    },
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: TAKEOVER,
    },
    {
      tools: ['dispatch_agent', 'hand_off'],
      text: HANDOFF_FIELDS,
    },
    { tools: ['dispatch_agent', 'create_task'], text: BRIEF_FIELDS },
    { tools: ['agent_status', 'wait_for_agents'], text: BELOW_SIGHT },
    { tools: ['wait_for_agents', 'kill_agent'], text: REPORT_SHAPE },
    { tools: ['kill_agent', 'stop_agent', 'pause_agent', 'resume_agent'], text: REACH },
    { tools: ['kill_agent', 'stop_agent'], text: ENDED_RUNS },
    { tools: ['stop_agent', 'pause_agent', 'resume_agent'], text: HELD_AGENT },
    { tools: ['stop_agent', 'pause_agent'], text: HELD_BELOW },
    { tools: ['pause_agent', 'stop_agent', 'wait_for_agents'], text: HOLD_ENDS_WAIT },
  ],
};
