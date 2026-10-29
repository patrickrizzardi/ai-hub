import { reportText } from '../claude/tools/contract';
import type { AgentReport } from '../claude/tools/contract';

/*
 * The message the hub sends an agent when a session it dispatched has finished and it was not
 * waiting for it (the wake-up, sessions/reports.ts): the session's report, the same text
 * wait_for_agents gives, and a line on what to do next. It is delivered like any message to the
 * agent, starting a run when the agent is idle and going into its running run otherwise, so the
 * whole message is one delimited block that says it is the hub's and not the user's.
 *
 * A transcript shows it flagged as the hub's (transcript.ts, withoutHubMessage). A message is
 * taken for the hub's when its whole text is one such block; a user who types one in that exact
 * shape sees their own message flagged in their own transcript, and the agent reads the same text
 * either way.
 */

const OPEN = '<hub-message>';
const CLOSE = '</hub-message>';

export const WAKE_UP_INTRO =
  'An agent you dispatched has finished its work. This message is from the hub, not from the user.';

export const WAKE_UP_GUIDANCE =
  'To follow up on the same job, send to this sessionId with dispatch_agent: the agent keeps its memory of what it did. For a new job, or once its context has grown large, dispatch a fresh agent instead: it starts lean.';

export const wakeUpMessage = (report: AgentReport): string =>
  [OPEN, WAKE_UP_INTRO, reportText(report), WAKE_UP_GUIDANCE, CLOSE].join('\n');

// The fixed text every wake-up carries, without the report; what the context breakdown counts.
export const WAKE_UP_FIXED_TEXT = [OPEN, WAKE_UP_INTRO, WAKE_UP_GUIDANCE, CLOSE].join('\n');

// A user message's text without the hub's wrapping, and whether it was a hub message.
export const withoutHubMessage = (text: string): { text: string; fromHub: boolean } => {
  const trimmed = text.trim();
  if (!trimmed.startsWith(`${OPEN}\n`) || !trimmed.endsWith(`\n${CLOSE}`)) {
    return { text, fromHub: false };
  }
  return { text: trimmed.slice(OPEN.length + 1, -CLOSE.length - 1), fromHub: true };
};
