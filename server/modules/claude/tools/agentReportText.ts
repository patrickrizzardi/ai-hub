import { CLOSING_REPLY_MARKER } from '../../../../shared/validation/ToolEvent';
import type { TurnTokens } from '../usage';
import type { AgentReport, AskedQuestion, ReportContext } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * A finished or questioning session as the dispatching agent reads it: how it ended, the hub's
 * measurements, its closing reply, the hub's note on a large context, and the question it asked.
 * Used by the tools that wait on, ask, stop or report on another agent and by the message that
 * wakes a dispatcher (sessions/hubMessage.ts).
 */

const seconds = (ms: number): string => `${Math.round(ms / 100) / 10} s`;

const count = (n: number): string => n.toLocaleString('en-US');

export const durationText = seconds;

const endings: Record<AgentReport['ended'], (report: AgentReport) => string> = {
  finished: () => 'finished',
  failed: (report) =>
    `FAILED (${report.errorKind === null ? '' : `${report.errorKind}: `}${report.error ?? 'no reason given'})`,
  stopped: () => 'stopped before it finished',
  interrupted: () => 'interrupted before it finished',
  stalled: (report) =>
    `STALLED${report.errorKind === null ? '' : ` (${report.errorKind})`}: the hub stopped it because nothing arrived from it for too long while no tool call was running`,
};

const endedText = (report: AgentReport): string => {
  const how = endings[report.ended](report);
  const along =
    report.interruptions === 0
      ? ''
      : `, after being interrupted ${report.interruptions === 1 ? 'once' : `${report.interruptions} times`}`;
  return `${how}${along}`;
};

const tokensText = ({ input, output, cacheRead, cacheWrite }: TurnTokens): string =>
  `${count(input + output + cacheRead + cacheWrite)} tokens (input ${count(input)}, output ${count(output)}, cache read ${count(cacheRead)}, cache write ${count(cacheWrite)})`;

// What a dispatcher reads under a back brief: what it is and the two ways to answer it.
const backBriefText = (sessionId: string): string =>
  `This is a back brief, awaiting your approval: the agent has restated its task and how it will do it, and has not started the work. To approve it, call dispatch_agent with sessionId ${sessionId} and approve: true (any text you give goes with the approval); the agent then starts the work. To change the task instead, send an addendum: dispatch_agent with sessionId ${sessionId} and your text, without approve; the agent then briefs you again.`;

// The hub's note on a session whose context is large: the figure, the choice it leaves the
// dispatcher, and, when the reply it is reading answers the hub's context nudge, that the reply is
// the wrap-up that nudge asked for. The nudge itself goes once per session (claude/execute.ts), so
// the figure is stated on every report, not only the first.
export const contextNoteText = (
  sessionId: string,
  { tokens, window, nudged }: ReportContext,
): string =>
  [
    `Hub note on session ${sessionId}: its context is ${count(tokens)} of ${count(window)} tokens.`,
    'This note is information, not a request to replace the session. If the next job needs what it already holds, send to this sessionId; otherwise dispatch a fresh agent, whose text must hold everything it needs. Nothing a session started is still running between its runs (every process ends with its run), so a job longer than one run must be sent as steps that each finish inside one run, to this session or a fresh one.',
    ...(nudged
      ? [
          'During this run the hub asked it to hand its work off with hand_off because its context had grown large (the hub asks once per session, so sending to this sessionId again will not repeat it). If it did, the session was handed off and its work, the agents it dispatched included, now belongs to its successor; if it replied instead, the closing reply above is a wrap-up and not necessarily the answer to your task, and the task may be unfinished.',
        ]
      : []),
  ].join(' ');

// One finished session as the agent reads it: how it ended, the hub's measurements, its reply, the
// hub's note on a large context, and for a back brief what to do with it.
export const reportText = (report: AgentReport): string =>
  [
    `Session ${report.sessionId}: ${endedText(report)}. Ran ${seconds(report.runMs)}, used ${tokensText(report.tokens)}.`,
    report.reply.trim() === ''
      ? 'It wrote no closing reply.'
      : `${CLOSING_REPLY_MARKER}${report.reply.trim()}`,
    ...(report.context === null ? [] : [contextNoteText(report.sessionId, report.context)]),
    ...(report.backBrief ? [backBriefText(report.sessionId)] : []),
  ].join('\n');

// A question asked of the caller as the agent reads it, in wait_for_agents and agent_status.
export const questionText = ({ questionId, sessionId, agentName, text }: AskedQuestion): string =>
  [
    `Session ${sessionId} (${escapePromptText(agentName)}) asks you a question (questionId ${questionId}). It is blocked until you answer it with answer_agent:`,
    text.trim(),
  ].join('\n');
