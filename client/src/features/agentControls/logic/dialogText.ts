import type { ControlsScope, ControlsSession } from '@shared/validation/AgentControls';

import type { TrackedRow } from './dialogModel';
import { holdTitle } from './holds';
import type { AgentLabel } from './holds';

/*
 * The words of the Stop and Kill dialogs that depend on the target and the live counts. Pure
 * functions: the dialogs only draw them.
 */

export const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? '' : 's'}`;

/** "Planner #31", or "this agent" when the preview does not hold the target (yet). */
export const targetLabelOf = (
  target: ControlsSession | undefined,
  agentName: (agentId: number) => string,
): string =>
  target === undefined ? 'this agent' : `${agentName(target.agentId)} #${target.agentId}`;

export const stopTitle = (scope: ControlsScope, liveRows: number, targetLabel: string): string =>
  scope.kind === 'all' ? `Stop ${plural(liveRows, 'agent')} now?` : `Stop ${targetLabel} now?`;

export const stopDescription = (scope: ControlsScope, lead: string | null): string =>
  scope.kind === 'all'
    ? 'Each is interrupted now and held. On Resume each carries on in order, told it was stopped mid-step. Only you can resume them.'
    : `It is interrupted now and held. Only you can resume it${lead === null ? '' : `; its lead, ${lead}, can’t`}. On Resume it carries on, told it was stopped mid-step.`;

export const killTitle = (scope: ControlsScope, agents: number, targetLabel: string): string =>
  scope.kind === 'all' ? `Kill ${plural(agents, 'agent')}?` : `Kill ${targetLabel}?`;

export const killDescription = (scope: ControlsScope, lead: string | null): string =>
  scope.kind === 'all'
    ? 'Everything listed is dropped now and can’t be got back. The agents stay and can be messaged again; nothing waits for them and any hold is cleared.'
    : `Its step and unread messages are dropped and can’t be got back. ${lead === null ? '' : `Its lead, ${lead}, gets no report. `}It stays and can be messaged again.`;

/** The foot's line: "Kills 6, after 2 calls · drops 14 unread messages". */
export const killSummary = (agents: number, after: number, unreadMessages: number): string => {
  const callsFirst = after === 1 ? 'its call' : `${after} calls`;
  return `Kills ${agents}${after > 0 ? `, after ${callsFirst}` : ''} · drops ${plural(unreadMessages, 'unread message')}`;
};

/** "Interrupts 3 now · lets 1 finish first", or that nothing is left once every agent finished. */
export const stopSummary = (allFinished: boolean, now: number, after: number): string => {
  if (allFinished) return 'Nothing left to interrupt';
  return `Interrupts ${now} now${after > 0 ? ` · lets ${after} finish first` : ''}`;
};

const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** "waiting on 3 agents", or "waiting" when it waits on an answer. */
export const waitingText = (waitingOn: number): string =>
  waitingOn === 0 ? 'waiting' : `waiting on ${plural(waitingOn, 'agent')}`;

/**
 * Stop's "Also held, nothing running": each agent and what holds it back: "Lead Agent #12 (waiting on
 * 3 agents) · Fixer #52 stays paused by Lead Agent #12 and stays paused after Resume all". An agent
 * you hold reads "(paused by you)". `waitingOn` counts the agents a waiting session waits on.
 */
export const alsoHeldText = (
  held: ReadonlyArray<ControlsSession>,
  agentName: (agentId: number) => string,
  agentLabel: AgentLabel,
  waitingOn: (session: ControlsSession) => number,
): string =>
  held
    .map((session) => {
      const label = `${agentName(session.agentId)} #${session.agentId}`;
      if (session.hold === null) {
        return session.state === 'waiting'
          ? `${label} (${waitingText(waitingOn(session))})`
          : label;
      }
      const title = lowerFirst(holdTitle(session.hold, agentLabel));
      return session.hold.owner
        ? `${label} (${title})`
        : `${label} stays ${title} and stays paused after Resume all`;
    })
    .join(' · ');

/** Every row's turn ended while the dialog was open: nothing is left to interrupt. */
export const rowsAllFinished = (rows: ReadonlyArray<TrackedRow>): boolean =>
  rows.length > 0 && rows.every((row) => row.finished);
