import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { durationText, questionText, reportText } from './agentReportText';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, WaitEntry } from './contract';

/*
 * wait_for_agents: block until sessions the caller dispatched (or, given by id, any session below them, observed only: hubOps.ts belowSight) have finished their current work (given
 * ids, or with none every one of its own that is running), then hand back each one's report (sessions/reports.ts). A report is given once: one a wait takes
 * is never also sent as a hub message, and one already sent as a hub message is not repeated here.
 * The wait is bounded by the hub's tool timeout (settings.ts) and stops nothing when it runs out.
 * A question an agent the caller dispatched asks it (askAgent.ts) ends the wait early, and is listed
 * first.
 *
 * The description names the timeout, so it is built from the setting in force for the run.
 */

export const waitForAgentsDescription = (waitMs: number): string =>
  [
    'Wait for agents you dispatched or consulted to finish their current work. Give their sessionIds, or leave them out to wait on every agent you dispatched or consulted that is still running (until still applies); with none running it answers at once and says so. Session ids come from dispatch_agent\'s answer (or consult_agent\'s), so never call this in the same turn as the dispatch: the ids do not exist until the dispatch has answered. until "all" (the default) answers when every one has finished, "any" as soon as one has. For each finished agent you get its closing reply and what the hub measured: how its run ended (finished, failed, stopped, interrupted, stalled), how long it ran and the tokens it used. A failed run says why, as a kind and a short reason, for example FAILED (overloaded: API overloaded (529)); the kinds are overloaded, rate_limit, auth, context_overflow, max_turns (the run reached the Max turns setting, one cap for every agent that the owner sets in Settings), api_error, tool_error, crash, restart, no_result, service and unknown, and a stalled run says stall. For every kind but service the reason is a short summary (at most 200 characters) and never the error text itself, which stays in the hub log. A service failure means a database or other service the project attaches did not start or could not be used, so the agent never ran: its reason, up to 1,000 characters, names the service and why, and for a start that failed it ends with the last lines of the log of the service itself, scrubbed of every password. If its context is large, the result ends with a hub note giving its sessionId, its context size and the choice between sending to that sessionId and dispatching a fresh agent. The hub asks an agent to hand its work off to a fresh session (hand_off) once per session, the first time its context grows large; a result from a run that was asked says so, and then the closing reply is not necessarily the answer to your task, so the task may be unfinished.',
    `A wait lasts at most ${Math.round(waitMs / 60_000)} minutes. An agent still working then is listed as still running and keeps working: wait again, or carry on and its result reaches you as a <hub-message> when it ends.`,
    'A hub restart ends your wait along with the run that made it. An agent you waited on whose run the restart cut starts again by itself, unless it is held, and its result then reaches you once, as a <hub-message> when it ends; wait for it again, or carry on.',
    'An agent that got a follow-up as its run ended runs again before it settles: its closing reply then holds each run\'s reply, labelled "Reply 1 of 2:" and so on, and the outcome, the failure and the context note are those of its last run.',
    'Each result is given once. An agent whose result already reached you in a <hub-message> is listed as idle. A result the hub failed to send you as a <hub-message> is given by your next wait on that agent.',
    'You may also give the sessionId of an agent below the agents you dispatched, at any depth (the ones they dispatched, and so on); a session outside your own dispatch tree answers "No such session". Such a wait only observes: the agent\'s result is shown to you and is also still delivered to the agent that dispatched it, as if you had not waited, so its result is not given once to you alone, and its idle line says its result went to its own dispatcher. Waiting with no ids covers only agents you dispatched yourself. Waiting on a session gives you no right to send to, kill, stop or pause it.',
    "The wait also ends as soon as nothing it waits on can still report, whether your own session is paused or not: every one of them is paused or stopped (by the owner, by you or another lead, by a cascade or by Pause all), killed, or idle with its result already given. It answers at once when that is so as it starts, and the moment the last agent that could report stops. It is a normal answer, not an error: the results it has, each paused or stopped agent marked as such with who holds it (the owner or a lead), and a last line saying nothing you wait on is running so the wait stopped early. A paused or stopped agent's result reaches you as a <hub-message> when it is resumed and finishes, so do not call wait_for_agents on it again now: end your step or do other work. An agent still running, or about to run with nothing holding it, keeps the wait going. An agent you waited on that ran its own wait_for_agents ends that wait the same way, so a chain of leads never waits on agents that cannot report.",
    'A pause or stop on your own session (from the owner, a lead above you, or Pause all) ends the wait at once instead of letting it run to its limit, since the agents you wait on may be held by the same pause and would never report. It is a normal answer, not an error: the results finished so far, the rest as still running, and a last line saying the wait ended early because you were paused. A wait you begin while such a hold stands answers at once the same way. Nothing is lost: a result you were not given reaches you in a later wait or as a <hub-message>. Wait again once you are resumed.',
    'An agent you dispatched may ask you a question (ask_agent) and is blocked until you answer. A wait returns early with every open question, and at once while one is open: answer each with answer_agent, then wait again.',
  ].join('\n\n');

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .min(1)
    .max(50)
    .optional()
    .describe(
      'Up to 50 session ids from dispatch_agent or consult_agent, at least 1; leave out to wait on every agent you dispatched or consulted that is still running',
    ),
  until: z.enum(['all', 'any']).optional().describe('"all" (default) or "any"'),
};

const NONE_RUNNING_TEXT =
  'No agent you dispatched or consulted is running, so there is nothing to wait for. Dispatch one first, or check agent_status.';

// Given when a hold on the caller's own session ended the wait (sessions/holdWake.ts).
const HELD_EARLY_TEXT =
  'This wait ended early because your session was paused or stopped. The agents above that are still running are not lost: a result you have not been given reaches you in a later wait_for_agents or as a <hub-message>. Wait again once you are resumed.';

// Given when nothing the wait is on can report (sessions/waitStalled.ts).
const NOTHING_RUNNING_TEXT =
  "Nothing you wait on is running, so this wait stopped early. A paused or stopped agent's result reaches you as a <hub-message> when it is resumed and finishes: do not call wait_for_agents on these again now, end your step or do other work.";

const holderText = (holder: 'owner' | 'lead'): string =>
  `paused or stopped by ${holder === 'owner' ? 'the owner' : 'a lead'} and runs nothing until it is resumed`;

const entryText = (entry: WaitEntry): string => {
  if (entry.state === 'idle' && entry.held !== undefined) {
    const goesTo = entry.below === true ? 'the agent that dispatched it' : 'you';
    return `Session ${entry.sessionId}: idle; it is ${holderText(entry.held)}, and a result it still owes reaches ${goesTo} as a <hub-message> when it is resumed and finishes.`;
  }
  if (entry.state === 'idle' && entry.below === true) {
    return `Session ${entry.sessionId}: idle; its last result went to the agent that dispatched it.`;
  }
  if (entry.state === 'finished') return reportText(entry.report);
  if (entry.state === 'question') return questionText(entry);
  if (entry.state === 'heldEarly') return HELD_EARLY_TEXT;
  if (entry.state === 'nothingRunning') return NOTHING_RUNNING_TEXT;
  if (entry.state === 'running') {
    return `Session ${entry.sessionId}: still running (${durationText(entry.runMs)} so far)${
      entry.held === undefined ? '' : `; it is ${holderText(entry.held)}`
    }.`;
  }
  return `Session ${entry.sessionId}: idle; its last result already reached you.`;
};

export const waitForAgentsTool = (
  ops: HubOps,
  waitMs: number,
): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'wait_for_agents',
    waitForAgentsDescription(waitMs),
    inputSchema,
    async ({ sessionIds, until = 'all' }, extra) => {
      try {
        const entries = await ops.wait(sessionIds, until, signalOf(extra));
        if (entries.length === 0) return toolText(NONE_RUNNING_TEXT);
        const finished = entries.filter((entry) => entry.state === 'finished');
        // an error only when everything it reports failed, so one failure among several does not
        // read as a failed wait
        const allFailed =
          finished.length === entries.length &&
          finished.every((entry) => entry.report.ended === 'failed');
        return toolText(entries.map(entryText).join('\n\n'), allFailed);
      } catch (error) {
        return failure('Wait refused', error);
      }
    },
    // waiting changes nothing, and saying so lets the CLI run it beside other calls
    { annotations: { readOnlyHint: true } },
  );
