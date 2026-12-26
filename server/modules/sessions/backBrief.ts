import type { SessionMode } from '../../../shared/validation/Session';
import { HubToolError } from '../claude/tools/contract';
import { addendumMessage, approvalMessage, backBriefMessage } from './hubMessage';
import { isBusy } from './turns';

/*
 * The back brief, as dispatch_agent drives it (hubOps.ts). A delegate line whose back brief switch
 * is on starts the agent it dispatches in brief mode (shared/validation/Session.ts): its first
 * message is the hub's back brief block before the task (hubMessage.ts), and it can only read until
 * the dispatcher approves (claude/modeHook.ts). Its report says it is a back brief (reports.ts).
 *
 * The dispatcher approves with a send carrying approve, which is refused for a session not in brief
 * mode and for one still running, since the mode changes between runs and never during one. The
 * approval turns the session to work (stored by dispatch.ts before the approval message starts its
 * next run). Any other send to a session in brief mode is an addendum: the hub's addendum block
 * before the text, and the session stays in brief mode and briefs again. A line with the switch off
 * dispatches in work mode, the text as it was written.
 */

// A new session along a line: its mode, its first message, and its title when the message is not
// to make it (a back brief's opens with the hub's block, so the title is made from the task).
const BACK_BRIEF_MENTION = /back[\s-]?brief/iu;

const HUB_ASKS_FOR_THE_PLAN =
  "text asks for a back brief. The hub's own request already asks the agent for its plan, how it will do the work, what it will check, its assumptions and its questions. Design questions from you belong to the specialist, which knows its field. Remove them from text and state the task, the intent and the facts.";

export const briefedStart = (
  backBrief: boolean,
  task: string,
  statedBrief?: string,
): { mode: SessionMode; text: string; title?: string } => {
  if (backBrief && statedBrief !== undefined && BACK_BRIEF_MENTION.test(task)) {
    throw new HubToolError(HUB_ASKS_FOR_THE_PLAN);
  }
  const given = statedBrief === undefined ? task : `${task}\n\n${statedBrief}`;
  return backBrief
    ? { mode: 'brief', text: backBriefMessage(given), title: task }
    : { mode: 'work', text: given };
};

// A send to a session the caller dispatched: the text it receives, and the mode it switches to.
export const briefedSend = (
  sessionId: string,
  mode: SessionMode,
  { text, approve }: { text: string; approve: boolean },
): { text: string; mode?: SessionMode } => {
  if (!approve) return { text: mode === 'brief' ? addendumMessage(text) : text };
  if (mode !== 'brief') {
    throw new HubToolError(
      `session ${sessionId} is not waiting for a back brief approval, so there is nothing to approve. Send your message without approve.`,
    );
  }
  if (isBusy(sessionId)) {
    throw new HubToolError(
      `session ${sessionId} is still writing its back brief. Approve it once the back brief has reached you.`,
    );
  }
  return { text: approvalMessage(text), mode: 'work' };
};
