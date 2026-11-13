import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';

import { useAcknowledgeRisk } from '../api/queries';
import type { ServerRow } from '../api/types';

/**
 * The advice shown once per server, when the user first connects it (the first host-key fetch): use
 * a user that is not root and has the least privileges the work needs. It is advice only and blocks
 * nothing. Its one button dismisses it, which records `riskAcknowledgedAt` so it does not show
 * again and carries on with what it interrupted; so does closing it any other way, and a failed
 * record never stops the fetch. With `readOnly` it is the "read it again" view of a server that
 * has already shown it.
 */
export const RiskDialog = ({
  server,
  readOnly = false,
  onClose,
  onContinue,
}: {
  readonly server: ServerRow;
  readonly readOnly?: boolean;
  readonly onClose: () => void;
  /** The advice was dismissed: the caller goes on with the fetch it interrupted. */
  readonly onContinue: () => void;
}): ReactElement => {
  const acknowledge = useAcknowledgeRisk(server.id);
  const dismiss = (): void => {
    if (readOnly) {
      onClose();
      return;
    }
    if (acknowledge.isPending) {
      return;
    }
    acknowledge.mutate(undefined, { onSettled: onContinue });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          dismiss();
        }
      }}
      title="Use a non-root user with the least privileges"
      footer={
        <Button disabled={acknowledge.isPending} onClick={dismiss}>
          {readOnly ? 'Close' : 'Got it, continue'}
        </Button>
      }
    >
      <div className="grid gap-3 rounded-control bg-warn-wash px-3.5 py-3 text-ui leading-normal text-prose ring-1 ring-warn-hair ring-inset">
        <div className="flex gap-2.5">
          <Icon name="warn" size={14} className="mt-0.5 flex-none text-warn" />
          <p className="m-0">
            Agents run commands on <b className="font-medium text-fg">{server.name}</b> as the SSH
            user you give. We highly advise using a user that is not root and has the least
            privileges for the task you need the tool for.
          </p>
        </div>
        <ul className="m-0 grid gap-1.5 pl-9">
          <li>
            Use a <b className="font-medium text-fg">non-root user</b> made for agents.
          </li>
          <li>
            Give it <b className="font-medium text-fg">only the rights the work needs</b>: for
            example, read logs and restart one service.
          </li>
          <li>Give agents access for a set time, and revoke it when the work is done.</li>
        </ul>
      </div>
    </Dialog>
  );
};
