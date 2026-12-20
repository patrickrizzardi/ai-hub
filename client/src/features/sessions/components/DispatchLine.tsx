import type { ReactElement } from 'react';

import type { AgentStatus } from '@/components/ui/AgentStatus';
import { AgentStatusMark } from '@/components/ui/AgentStatus';
import { EventRow } from '@/components/ui/EventRow';

interface DispatchLineProps {
  readonly agent: string;
  readonly task: string;
  readonly status: AgentStatus;
  readonly steps: number;
  readonly elapsed: string;
  readonly cost: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactElement;
}

export const DispatchLine = ({
  agent,
  task,
  status,
  steps,
  elapsed,
  cost,
  open,
  onOpenChange,
  children,
}: DispatchLineProps): ReactElement => (
  <EventRow
    icon={<AgentStatusMark status={status} />}
    name="Dispatched"
    detail={
      <span className="font-sans text-ui text-dim">
        <b className="font-medium text-fg">{agent}</b> · {task}
      </span>
    }
    trailing={
      <span className="flex-none font-mono text-small text-dim">
        {[`${steps} steps`, elapsed, cost].filter((figure) => figure !== '').join(' · ')}
      </span>
    }
    open={open}
    onOpenChange={onOpenChange}
    lineClassName="min-h-8 max-sm:min-h-11"
  >
    {open ? <div className="pt-1 pb-2.5">{children}</div> : null}
  </EventRow>
);
