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
  /** Pause all or Stop all is ending its current step; so is a Pause waiting on a tool call. */
  | 'stopping'
  /** You paused it, or Pause all did (it was running then); it holds what reaches it until you resume it. */
  | 'held'
  /** You stopped it mid-step (Stop, or Stop all); it holds what reaches it until you resume it. */
  | 'stopped'
  /** An agent paused or stopped it; its lead or Resume all releases it. */
  | 'paused';

/** The colour of an agent's current-step line: cyan while working, amber waiting, faint when done. */
export const stepTones: Record<AgentStatus, string> = {
  running: 'text-acc-2',
  waiting: 'text-warn',
  done: 'text-faint',
  failed: 'text-crit',
  stopping: 'text-warn',
  held: 'text-warn',
  stopped: 'text-warn',
  paused: 'text-dim',
};

/** The filled pause glyph of a row Pause all holds (amber) or the owner paused (grey). */
const PauseMark = ({
  label,
  tone,
}: {
  readonly label: string;
  readonly tone: string;
}): ReactElement => (
  <svg width="11" height="11" viewBox="0 0 12 12" role="img" aria-label={label}>
    <rect x="2" y="1.5" width="2.8" height="9" rx=".6" className={tone} />
    <rect x="7.2" y="1.5" width="2.8" height="9" rx=".6" className={tone} />
  </svg>
);

/** The filled square of a row you stopped mid-step. */
const StopMark = ({
  label,
  tone,
}: {
  readonly label: string;
  readonly tone: string;
}): ReactElement => (
  <svg width="11" height="11" viewBox="0 0 12 12" role="img" aria-label={label}>
    <rect x="2" y="2" width="8" height="8" rx="1" className={tone} />
  </svg>
);

const marks: Record<AgentStatus, ReactElement> = {
  running: <Spinner size={12} label="Running" />,
  waiting: <StatusDot status="warn" pulse size="md" label="Waiting for an answer" />,
  done: <StatusDot status="ok" pulse={false} size="md" label="Done" />,
  failed: <StatusDot status="crit" pulse={false} size="md" label="Ended without finishing" />,
  stopping: <Spinner size={12} tone="warn" label="Stopping" />,
  held: <PauseMark label="Held" tone="fill-warn" />,
  stopped: <StopMark label="Stopped" tone="fill-warn" />,
  paused: <PauseMark label="Paused" tone="fill-dim" />,
};

/** The 12px mark in front of an agent: a spinner while it works, an amber pulse, a green or red dot. */
export const AgentStatusMark = ({ status }: { readonly status: AgentStatus }): ReactElement => (
  <span className="grid size-3 flex-none place-items-center">{marks[status]}</span>
);
