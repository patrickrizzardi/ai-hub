import { Op } from 'sequelize';
import type {
  ControlsPreview,
  ControlsScope,
  ControlsSession,
} from '../../../shared/validation/AgentControls';
import Session from '../../database/models/Session';
import { coveredByAllHold } from './allHold';
import { reportReceiverOf } from './reports';
import { holdOf, liveStateOf } from './runState';
import { sessionsAtAndBelow } from './sessions';
import { currentToolCall } from './toolCalls';
import { busyFor, heldSessionIds, runningSessionIds, runningTurn, unreadCount } from './turns';

/*
 * The live data of the Stop and Kill dialogs (shared/validation/AgentControls.ts ControlsPreview):
 * for a target set, every session that runs, is held, or has something unread, with what it is
 * doing now. Read from process memory (turns, tool calls, holds) and one query for the rows (plus one
 * parent read per running session with no dispatcher, reports.ts reportReceiverOf), so a push costs
 * a few milliseconds; nothing is stored. The set is the user's sessions, or one session
 * and the ones below it (sessions.ts sessionsAtAndBelow), the retired ones left out.
 */

const HOLD_ATTRIBUTES = [
  'id',
  'agentId',
  'parentSessionId',
  'createdAt',
  'paused',
  'retired',
  'ownerHold',
  'agentHold',
  'pausedByAgentId',
  'holdStopped',
] as const;

// The hold a session is under as the owner sees it: its own stored holds, plus the owner-wide one
// when it covers the session, which counts as the owner's.
const holdOfSession = (row: Session, ownerWide: boolean): ControlsSession['hold'] => {
  const own = holdOf(row);
  if (!ownerWide) return own;
  return {
    owner: true,
    agentHold: own?.agentHold ?? false,
    agentId: own?.agentId ?? null,
    stopped: own?.stopped ?? false,
  };
};

const sessionOf = async (
  row: Session,
  agentId: number,
  ownerWide: boolean,
  now: number,
): Promise<ControlsSession> => {
  const turnRuns = runningTurn(row.id) !== undefined;
  const busy = busyFor(row.id);
  const call = currentToolCall(row.id);
  const owesReport = turnRuns && (await reportReceiverOf(row.id)) !== undefined;
  return {
    sessionId: row.id,
    agentId,
    parentSessionId: row.parentSessionId,
    state: liveStateOf(row.id, turnRuns),
    toolCall:
      call === null
        ? null
        : { id: call.id, name: call.name, label: call.label, startedAt: call.startedAt },
    runStartedAt: turnRuns && busy !== null ? new Date(now - busy).toISOString() : null,
    unreadMessages: unreadCount(row.id),
    // a run that settles reports to whoever the delivery path would send it to; a stopped one sends nothing
    pendingReports: owesReport ? 1 : 0,
    hold: holdOfSession(row, ownerWide),
  };
};

/*
 * The preview of `scope` for the user. A session of the scope that is not the user's is not in the
 * result: the caller checks ownership first (controls.ts ownedSession). O(sessions in the set)
 * time and memory, one query for the set and one for the rows.
 */
export const controlsPreview = async (
  userId: number,
  scope: ControlsScope,
): Promise<ControlsPreview> => {
  const live = [...new Set([...runningSessionIds(userId), ...heldSessionIds(userId)])];
  const inScope =
    scope.kind === 'agent' ? await sessionsAtAndBelow(userId, [scope.sessionId]) : null;
  const rows = await Session.findAll({
    attributes: [...HOLD_ATTRIBUTES],
    where: {
      userId,
      retired: false,
      [Op.or]: [{ paused: true }, { id: { [Op.in]: live } }],
      ...(inScope === null ? {} : { id: { [Op.in]: inScope } }),
    },
    order: [['createdAt', 'ASC']],
  });
  const now = Date.now();
  const shown = await Promise.all(
    rows.flatMap((row) =>
      // a session whose agent is gone has no agent to show; it cannot run
      row.agentId === null
        ? []
        : [sessionOf(row, row.agentId, coveredByAllHold(row.id, userId), now)],
    ),
  );
  const sessions = shown.filter(
    (session) =>
      session.state !== 'idle' ||
      session.hold !== null ||
      session.unreadMessages > 0 ||
      session.pendingReports > 0,
  );
  const target = scope.kind === 'agent' ? scope.sessionId : null;
  const ordered = [
    ...sessions.filter((session) => session.sessionId === target),
    ...sessions.filter((session) => session.sessionId !== target),
  ];
  return { scope, at: new Date(now).toISOString(), sessions: ordered };
};
