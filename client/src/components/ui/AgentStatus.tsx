import type { ReactElement } from 'react';

import { Spinner } from './Spinner';
import { StatusDot } from './StatusDot';

/**
 * Where a dispatched agent stands: working, stopped for you to approve something, finished, or
 * ended without finishing (failed, stopped, stalled).
 */
export type AgentStatus = 'running' | 'waiting' | 'done' | 'failed';

/** The colour of an agent's current-step line: cyan while working, amber waiting, faint when done. */
export const stepTones: Record<AgentStatus, string> = {
  running: 'text-acc-2',
  waiting: 'text-warn',
  done: 'text-faint',
  failed: 'text-crit',
};

const marks: Record<AgentStatus, ReactElement> = {
  running: <Spinner size={12} label="Running" />,
  waiting: <StatusDot status="warn" pulse size="md" label="Waiting for an answer" />,
  done: <StatusDot status="ok" pulse={false} size="md" label="Done" />,
  failed: <StatusDot status="crit" pulse={false} size="md" label="Ended without finishing" />,
};

/** The 12px mark in front of an agent: a spinner while it works, an amber pulse, a green or red dot. */
export const AgentStatusMark = ({ status }: { readonly status: AgentStatus }): ReactElement => (
  <span className="grid size-3 flex-none place-items-center">{marks[status]}</span>
);
