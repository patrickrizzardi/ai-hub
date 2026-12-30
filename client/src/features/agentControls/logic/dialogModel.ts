import { plural } from '@/lib/words';
import type { ControlsSession } from '@shared/validation/AgentControls';

/*
 * What the Stop and Kill dialogs show and send, worked out from the live preview
 * (shared/validation/AgentControls.ts). Pure functions: the dialogs only draw their results.
 */

/** One row of the Stop dialog: an agent that was running while the dialog was open. */
export interface TrackedRow {
  readonly session: ControlsSession;
  /** Its turn ended while the dialog was open: nothing is left to interrupt. */
  readonly finished: boolean;
}

// Running means a step to cut: an agent blocked in wait_for_agents or on an answer (state waiting) has
// nothing running, so Stop leaves it to "Also held" and Kill lists it with nothing to cut.
const isActive = (session: ControlsSession): boolean => session.state === 'running';

/**
 * How many agents a waiting session waits on: the sessions of the preview it dispatched that still
 * work. Zero when it waits on an answer or its dispatches are not in the preview.
 */
export const waitingOnCount = (
  sessions: ReadonlyArray<ControlsSession>,
  waiting: ControlsSession,
): number =>
  sessions.filter(
    (candidate) => candidate.parentSessionId === waiting.sessionId && candidate.state !== 'idle',
  ).length;

/**
 * The Stop dialog's rows after a new preview. A row stays where it was when its agent ends its turn
 * (it dims, it is not removed), and an agent that starts running while the dialog is open is added
 * at the bottom. O(n) time and memory for n rows.
 */
export const trackRows = (
  previous: ReadonlyArray<TrackedRow>,
  sessions: ReadonlyArray<ControlsSession>,
): Array<TrackedRow> => {
  const current = new Map(sessions.map((session) => [session.sessionId, session]));
  const known = new Set(previous.map((row) => row.session.sessionId));
  const kept = previous.map((row): TrackedRow => {
    const now = current.get(row.session.sessionId);
    return now !== undefined && isActive(now)
      ? { session: now, finished: false }
      : { session: row.session, finished: true };
  });
  const added = sessions
    .filter((session) => isActive(session) && !known.has(session.sessionId))
    .map((session): TrackedRow => ({ session, finished: false }));
  return [...kept, ...added];
};

/** Held, waiting or idle sessions the Stop dialog does not list as rows: "Also held, nothing running". */
export const alsoHeldOf = (
  sessions: ReadonlyArray<ControlsSession>,
  rows: ReadonlyArray<TrackedRow>,
): Array<ControlsSession> => {
  const listed = new Set(rows.map((row) => row.session.sessionId));
  return sessions.filter((session) => !listed.has(session.sessionId) && !isActive(session));
};

/** A row's "Let this finish" applies only while it has a tool call open and its turn has not ended. */
export const canLetFinish = (row: TrackedRow): boolean =>
  !row.finished && row.session.state === 'running' && row.session.toolCall !== null;

/** The ids to send as letFinish: the ticked rows that can still be let through. */
export const letFinishIds = (
  rows: ReadonlyArray<TrackedRow>,
  ticked: ReadonlySet<string>,
): Array<string> =>
  rows
    .filter((row) => canLetFinish(row) && ticked.has(row.session.sessionId))
    .map((row) => row.session.sessionId);

export interface StopCounts {
  /** Interrupted now. */
  readonly now: number;
  /** Let finish, then held. */
  readonly after: number;
}

export const stopCounts = (
  rows: ReadonlyArray<TrackedRow>,
  ticked: ReadonlySet<string>,
): StopCounts => {
  const after = letFinishIds(rows, ticked).length;
  return { now: rows.filter((row) => !row.finished).length - after, after };
};

/** The Stop primary: "Stop 3 now, 1 after", "Stop 4 now", or "Hold all now" once every agent finished. */
export const stopPrimaryLabel = (
  rows: ReadonlyArray<TrackedRow>,
  ticked: ReadonlySet<string>,
): string => {
  if (rows.every((row) => row.finished)) return 'Hold all now';
  const { now, after } = stopCounts(rows, ticked);
  return after === 0 ? `Stop ${now} now` : `Stop ${now} now, ${after} after`;
};

/** The short primary of a phone sheet: "Stop 3, 1 after". */
export const stopPrimaryShort = (
  rows: ReadonlyArray<TrackedRow>,
  ticked: ReadonlySet<string>,
): string => {
  if (rows.every((row) => row.finished)) return 'Hold all now';
  const { now, after } = stopCounts(rows, ticked);
  return after === 0 ? `Stop ${now} now` : `Stop ${now}, ${after} after`;
};

export interface KillTotals {
  readonly agents: number;
  readonly runningSteps: number;
  readonly unreadMessages: number;
  readonly reports: number;
  /** Ticked rows whose call finishes first. */
  readonly after: number;
}

/** What Kill drops, summed over the listed agents. */
export const killTotals = (
  sessions: ReadonlyArray<ControlsSession>,
  ticked: ReadonlySet<string>,
): KillTotals => ({
  agents: sessions.length,
  runningSteps: sessions.filter(isActive).length,
  unreadMessages: sessions.reduce((sum, session) => sum + session.unreadMessages, 0),
  reports: sessions.reduce((sum, session) => sum + session.pendingReports, 0),
  after: sessions.filter(
    (session) =>
      session.state === 'running' && session.toolCall !== null && ticked.has(session.sessionId),
  ).length,
});

export interface LossChip {
  readonly text: string;
  readonly tone: 'warn' | 'crit' | 'mute';
}

const editTools = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const readTools = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']);

/** What interrupting this tool call (or, with none open, the model's step) would lose. */
const stepLoss = (session: ControlsSession): string | null => {
  if (session.state === 'waiting') return null;
  const name = session.toolCall?.name ?? null;
  if (name === null) return session.state === 'running' ? 'the reply it is writing' : null;
  if (name === 'Bash') return 'partial command output';
  if (editTools.has(name)) return 'the edit, if not yet written';
  if (readTools.has(name)) return 'the result so far';
  return 'the call in progress';
};

/** The chips of a Stop row: what the cut step loses; none for a row let through (nothing is lost). */
export const stopChips = (session: ControlsSession, letFinish: boolean): Array<LossChip> => {
  if (letFinish) return [];
  const loss = stepLoss(session);
  return loss === null ? [] : [{ text: loss, tone: 'warn' }];
};

/**
 * The chips of a Kill row: the step it drops (and the running command, for Bash) and the unread
 * messages. A row let through keeps its call's output, so its step chips go.
 */
export const killChips = (session: ControlsSession, letFinish: boolean): Array<LossChip> => {
  const chips: Array<LossChip> = [];
  if (isActive(session) && !letFinish) {
    if (session.toolCall?.name === 'Bash') {
      chips.push({ text: 'Bash killed', tone: 'crit' }, { text: 'partial output', tone: 'crit' });
    } else {
      const loss = stepLoss(session);
      chips.push({ text: loss ?? 'its step', tone: 'crit' });
    }
  }
  if (session.unreadMessages > 0) {
    chips.push({
      text:
        session.state === 'idle' && session.hold !== null
          ? `${session.unreadMessages} waiting ${session.unreadMessages === 1 ? 'message' : 'messages'}`
          : `${session.unreadMessages} unread`,
      tone: 'crit',
    });
  }
  return chips;
};

/** How long a call has run, in ms, by the server's clock: `skew` is local now minus the preview's `at`. */
export const runningForMs = (startedAt: string, now: number, skew: number): number =>
  Math.max(0, now - skew - Date.parse(startedAt));

/** A call running for a minute or more is worth letting finish: its clock turns amber. */
export const isLongRunning = (ms: number): boolean => ms >= 60_000;

/** "4 running steps and their commands · 14 unread messages · 5 reports ..." without the zero parts. */
export const killDropsText = (totals: KillTotals): string => {
  const parts: Array<string> = [];
  if (totals.runningSteps > 0) {
    parts.push(
      `${totals.runningSteps} running ${totals.runningSteps === 1 ? 'step' : 'steps'} and their commands`,
    );
  }
  if (totals.unreadMessages > 0) {
    parts.push(
      `${totals.unreadMessages} unread ${totals.unreadMessages === 1 ? 'message' : 'messages'}`,
    );
  }
  if (totals.reports > 0) {
    parts.push(
      `${plural(totals.reports, 'report')} that would have gone up to ${totals.reports === 1 ? 'its lead' : 'their leads'}`,
    );
  }
  return parts.join(' · ');
};
