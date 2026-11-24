import type { ReactElement } from 'react';

import { Spinner } from './Spinner';
import { StatusDot } from './StatusDot';

/**
 * Where a dispatched agent stands: working, stopped for you to approve something, finished, or
 * ended without finishing (failed, stopped, stalled).
 */
export type AgentStatus =
  | 'running'
  | 'waiting'
  | 'done'
  | 'failed'
  /** Pause all is ending its current step. */
  | 'stopping'
  /** Pause all stopped it; it holds what reaches it until Resume all. */
  | 'held';

/** The colour of an agent's current-step line: cyan while working, amber waiting, faint when done. */
export const stepTones: Record<AgentStatus, string> = {
  running: 'text-acc-2',
  waiting: 'text-warn',
  done: 'text-faint',
  failed: 'text-crit',
  stopping: 'text-warn',
  held: 'text-warn',
};

const marks: Record<AgentStatus, ReactElement> = {
  running: <Spinner size={12} label="Running" />,
  waiting: <StatusDot status="warn" pulse size="md" label="Waiting for an answer" />,
  done: <StatusDot status="ok" pulse={false} size="md" label="Done" />,
  failed: <StatusDot status="crit" pulse={false} size="md" label="Ended without finishing" />,
  stopping: <Spinner size={12} tone="warn" label="Stopping" />,
  held: (
    <svg width="11" height="11" viewBox="0 0 12 12" role="img" aria-label="Held by Pause all">
      <rect x="2" y="1.5" width="2.8" height="9" rx=".6" className="fill-warn" />
      <rect x="7.2" y="1.5" width="2.8" height="9" rx=".6" className="fill-warn" />
    </svg>
  ),
};

/** The 12px mark in front of an agent: a spinner while it works, an amber pulse, a green or red dot. */
export const AgentStatusMark = ({ status }: { readonly status: AgentStatus }): ReactElement => (
  <span className="grid size-3 flex-none place-items-center">{marks[status]}</span>
);
