import type { ToolBlock } from './toolBlocks';

const BELOW_SIGHT = `It may be given the sessionId of any agent below the ones you dispatched, at any depth, to look at it; a session outside your dispatch tree answers "No such session". Seeing a session gives you no right to send to, kill, stop or pause it. Open questions from agents you dispatched (ask_agent) are listed first; answer each with answer_agent.`;

const REPORT_SHAPE = `Its answer gives the agent's report: how the run ended (finished, failed, stopped, interrupted, stalled), how long it ran, the tokens it used and its closing reply, followed by a hub note when the agent's context is large. A failed run says why, as a kind and a short reason, for example FAILED (overloaded: API overloaded (529)). The kinds are overloaded, rate_limit, auth, context_overflow, max_turns (the owner's Max turns setting), api_error, tool_error, crash, restart, no_result, service and unknown; a stalled run says stall. A service failure means a database or other service the project attaches did not start or could not be used, so the agent never ran: its reason names the service and ends with the last lines of the service's log.`;

const REACH = `It acts on an agent you dispatched or consulted while your org line to it stands (any other id answers "No such session") and goes down the tree, at any depth: to the agents it dispatched, the ones those dispatched, and so on.`;

const ENDED_RUNS = `A run it ends does not report to the agent above it, so a session ended under a dispatcher never wakes it. A command running at that moment is killed part-way and may leave half-finished changes. To change an agent's direction instead, send a new message with dispatch_agent and interrupt.`;

const HELD_AGENT = `A held agent takes no new message: what is sent to it meanwhile, yours and the hub's, waits in order, through a hub restart too, and starts one run when the hold is released. A hold the owner set (the owner's Pause, Stop, Pause all or Stop all) is never released by you: the messages keep waiting until the owner releases it. A hold set by a lead (pause_agent or stop_agent) is released by resume_agent.`;

const HELD_BELOW = `Its answer lists the agent and each agent below it that this call held. An agent below that already carries your hold is left as it was and not listed: it stays held on its own, and resuming the agent you held does not resume it. An agent that a held agent dispatches or consults while it finishes is created held too and starts when the hold on its dispatcher is released. Resume with resume_agent on the agent you held: it also resumes the agents below it that this hold held.`;

const HOLD_ENDS_WAIT = `A pause or stop on an agent, from a lead, the owner or Pause all, ends any wait_for_agents or wait_for_checks that held agent is in at once, with a normal answer: what it had so far and a last line saying the wait ended early because it was held. A wait the held agent begins answers the same way. Nothing is lost: a result not yet given reaches the held agent in a later wait or as a <hub-message>, once it is resumed. For wait_for_agents the held agent is you.`;

export const agentControlBlock: ToolBlock = {
  id: 'agentControl',
  version: 2,
  sections: [
    { tools: ['agent_status', 'wait_for_agents'], text: BELOW_SIGHT },
    { tools: ['wait_for_agents', 'kill_agent'], text: REPORT_SHAPE },
    { tools: ['kill_agent', 'stop_agent', 'pause_agent', 'resume_agent'], text: REACH },
    { tools: ['kill_agent', 'stop_agent'], text: ENDED_RUNS },
    { tools: ['stop_agent', 'pause_agent', 'resume_agent'], text: HELD_AGENT },
    { tools: ['stop_agent', 'pause_agent'], text: HELD_BELOW },
    { tools: ['pause_agent', 'stop_agent', 'wait_for_agents'], text: HOLD_ENDS_WAIT },
  ],
};
