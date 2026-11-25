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

/** Stop's "Also held, nothing running": each agent, and who held it. */
export const alsoHeldText = (
  held: ReadonlyArray<ControlsSession>,
  agentName: (agentId: number) => string,
  agentLabel: AgentLabel,
): string =>
  held
    .map((session) => {
      const label = `${agentName(session.agentId)} #${session.agentId}`;
      return session.hold === null
        ? label
        : `${label} (${holdTitle(session.hold, agentLabel).toLowerCase()})`;
    })
    .join(' · ');

/** Every row's turn ended while the dialog was open: nothing is left to interrupt. */
export const rowsAllFinished = (rows: ReadonlyArray<TrackedRow>): boolean =>
  rows.length > 0 && rows.every((row) => row.finished);
