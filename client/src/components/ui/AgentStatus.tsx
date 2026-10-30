import type { ReactElement } from 'react';

import { Spinner } from './Spinner';
import { StatusDot } from './StatusDot';

/** Where a dispatched agent stands: working, stopped for you to approve something, or finished. */
export type AgentStatus = 'running' | 'waiting' | 'done';

/** The colour of an agent's current-step line: cyan while working, amber waiting, faint when done. */
export const stepTones: Record<AgentStatus, string> = {
  running: 'text-acc-2',
  waiting: 'text-warn',
  done: 'text-faint',
};

const marks: Record<AgentStatus, ReactElement> = {
  running: <Spinner size={12} label="Running" />,
  waiting: <StatusDot status="warn" pulse size="md" label="Waiting for you" />,
  done: <StatusDot status="ok" pulse={false} size="md" label="Done" />,
};

/** The 12px mark in front of an agent: a spinner while it works, an amber pulse, a green dot. */
export const AgentStatusMark = ({ status }: { readonly status: AgentStatus }): ReactElement => (
  <span className="grid size-3 flex-none place-items-center">{marks[status]}</span>
);
