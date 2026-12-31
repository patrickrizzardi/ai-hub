import type { ReactElement } from 'react';

import { Button } from './Button';

interface ApprovalBoxProps {
  readonly agent: string;
  readonly command: string;
  readonly project: string;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
}

export const ApprovalBox = ({
  agent,
  command,
  project,
  onApprove,
  onDeny,
}: ApprovalBoxProps): ReactElement => (
  <div
    role="group"
    aria-label={`${agent} is waiting for approval`}
    className="mt-1.5 mr-2 mb-2 ml-[34px] grid gap-2 rounded-control bg-warn-wash px-3 py-2.5 text-ui leading-normal ring-1 ring-warn-hair ring-inset"
  >
    <p className="m-0">
      <b className="font-semibold">{agent}</b> wants to run{' '}
      <code className="rounded-chip bg-bg px-1.5 py-0.5 font-mono text-small text-acc-2">
        {command}
      </code>{' '}
      in {project}
    </p>
    <div className="flex justify-end gap-1.5">
      <Button variant="secondary" size="sm" onClick={onDeny}>
        Deny
      </Button>
      <Button size="sm" onClick={onApprove}>
        Approve
      </Button>
    </div>
  </div>
);
