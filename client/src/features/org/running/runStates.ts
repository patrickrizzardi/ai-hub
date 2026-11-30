import { isOwnerStarted } from '@/features/sessions/logic/ownerStarted';

import type { RunState } from './sessionTrees';
import type { RunningSession } from './useRunning';

/** Every state's name, and what it says in a tooltip (the mockup's key). */
export const stateInfo: Record<RunState, { readonly label: string; readonly tip: string }> = {
  run: { label: 'Running', tip: 'Cyan: the session is working now.' },
  need: { label: 'Needs you', tip: 'Amber: only you can unblock this.' },
  wait: {
    label: 'Waiting on agent',
    tip: 'Dim cyan: waiting for another agent, not for you.',
  },
  idle: { label: 'Idle', tip: 'Grey: open, nothing to do.' },
  done: { label: 'Done', tip: 'Green: finished and reported.' },
  fail: { label: 'Failed', tip: 'Red: ended with an error.' },
  stall: { label: 'Stalled', tip: 'Amber: no activity past the stall timeout.' },
  stop: {
    label: 'Stopped',
    tip: 'Grey: you stopped it, or it was interrupted.',
  },
};

/**
 * The definition every "Lead" badge carries. It never names an agent: a lead is a position (ui-
 * standards, Org chart), so any agent can hold it and the one you talk to with no project never does.
 */
/** The states that want the user: shown in a tree's "needs you" count. */
export const ATTENTION: ReadonlySet<RunState> = new Set<RunState>(['need', 'fail', 'stall']);

/**
 * Whether a session wants Chief: its state is in `ATTENTION` and Chief's own run is the one that
 * must act, a session nobody dispatched or one handed to an agent (`isOwnerStarted`). A dispatched
 * session's failure or stall goes to its dispatcher, as its question already reads `wait` in
 * `runState`. The one rule behind every "needs you" count outside the Running chart, which keeps
 * drawing every `ATTENTION` state under its lead.
 */
export const needsOwner = (node: Pick<RunningSession, 'state' | 'session'>): boolean =>
  ATTENTION.has(node.state) && isOwnerStarted(node.session);

export const LEAD_TIP =
  'Project lead: the session that crossed into this project. Its own project is set, and whatever dispatched it works outside the project, or you started it here. Any agent can be a lead; the agent you talk to with no project never is.';

/** What a node's age reads: "now", "12m", "1h 14m". */
export const formatAge = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest === 0 ? '' : ` ${rest}m`}`;
};
