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
    'Wait for agents you dispatched or consulted to finish their current work, then take each one\'s report. until "all" (the default) answers when every one has finished, "any" as soon as one has. With no sessionIds it waits on every agent you dispatched or consulted that is running (until still applies); with none running it answers at once and says so. Your own session or one above you is refused: it waits on you.',
    `A wait lasts at most ${Math.round(waitMs / 60_000)} minutes. An agent still working then is listed as still running and keeps working: wait again, or carry on and its result reaches you as a <hub-message> when it ends.`,
    'A hub restart ends your wait along with its run. An agent you waited on whose run the restart cut starts again by itself, unless it is held, and its result then reaches you once, as a <hub-message>.',
    'An agent that got a follow-up as its run ended runs again before it settles: its closing reply then holds each run\'s reply, labelled "Reply 1 of 2:" and so on, and the outcome, failure and context note are those of its last run.',
    'Each result is given once: an agent whose result already reached you in a <hub-message> is listed as idle, and a result the hub failed to send you is given by your next wait on that agent.',
    'A session below the agents you dispatched is only observed: its result is shown to you and still delivered to the agent that dispatched it, and its idle line says so. With no sessionIds only agents you dispatched or consulted yourself are waited on.',
    "The wait also ends as soon as nothing it waits on can still report: every one is paused or stopped (by the owner, a lead or Pause all), killed, or idle with its result already given. It answers at once when that is so as it starts. This is a normal answer, not an error: the results it has, each paused or stopped agent marked with who holds it (the owner or a lead), and a last line saying nothing you wait on is running. A held agent's result reaches you as a <hub-message> when it is resumed and finishes, so do not wait on it again now. An agent you waited on that ran its own wait_for_agents ends that wait the same way, so a chain of leads never waits on agents that cannot report.",
    'A wait returns early with every question your agents asked you (ask_agent), and at once while one is open: after answering with answer_agent, wait again.',
  ].join('\n\n');

const inputSchema = {
  sessionIds: z
    .array(z.string())
    .min(1)
    .max(50)
    .optional()
    .describe(
      'From dispatch_agent or consult_agent, or from further down your tree; leave out to wait on every agent you dispatched or consulted that is running',
    ),
  until: z.enum(['all', 'any']).optional(),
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
