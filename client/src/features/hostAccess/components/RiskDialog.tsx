import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { describeFailure } from '@/lib/failure';

import { useAcknowledgeRisk } from '../api/queries';
import type { ServerRow } from '../api/types';

/**
 * The at-your-own-risk box (1c), shown before the first connection to a server: the first host-key
 * fetch on a server whose risk is not yet acknowledged. It needs a tick and Acknowledge, which
 * stamps that server (`riskAcknowledged`); Acknowledge is a neutral button because it is a gate,
 * not a goal. With `readOnly` it is the "Read it again" view of an acknowledged server.
 */
export const RiskDialog = ({
  server,
  readOnly = false,
  onClose,
  onAcknowledged,
}: {
  readonly server: ServerRow;
  readonly readOnly?: boolean;
  readonly onClose: () => void;
  /** The server is acknowledged: the caller goes on with what the box stopped. */
  readonly onAcknowledged: (server: ServerRow) => void;
}): ReactElement => {
  const acknowledge = useAcknowledgeRisk(server.id);
  const [understood, setUnderstood] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title="Before any agent connects: this is at your own risk"
      busy={acknowledge.isPending}
      footer={
        readOnly ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" disabled={acknowledge.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              disabled={!understood || acknowledge.isPending}
              onClick={() => acknowledge.mutate(undefined, { onSuccess: onAcknowledged })}
            >
              {acknowledge.isPending ? 'Saving…' : 'Acknowledge'}
            </Button>
          </>
        )
      }
      notice={
        acknowledge.isError ? (
          <span role="alert" className="text-small leading-[1.4] text-crit">
            {describeFailure(acknowledge.error).message}
          </span>
        ) : undefined
      }
    >
      <div className="grid gap-3 rounded-control bg-warn-wash px-3.5 py-3 text-ui leading-normal text-prose ring-1 ring-warn-hair ring-inset">
        <div className="flex gap-2.5">
          <Icon name="warn" size={14} className="mt-0.5 flex-none text-warn" />
          <p className="m-0">
            Agents run commands on <b className="font-medium text-fg">{server.name}</b> as the SSH
            user you give. The hub logs and scrubs them, but cannot undo what a command does.
          </p>
        </div>
        <ul className="m-0 grid gap-1.5 pl-9">
          <li>
            Use a <b className="font-medium text-fg">non-root user</b> made for agents, never root.
          </li>
          <li>
            Give it <b className="font-medium text-fg">only the rights the work needs</b> (least
            privilege): for example, read logs and restart one service.
          </li>
          <li>Give agents access for a set time, and revoke it when the work is done.</li>
        </ul>
        {readOnly ? (
          <p className="m-0 pl-7 text-small text-dim">
            ✓ Acknowledged for this server
            {server.riskAcknowledgedAt === null
              ? ''
              : ` on ${server.riskAcknowledgedAt.slice(0, 10)}`}
            .
          </p>
        ) : (
          <label className="flex items-center gap-2.5 pl-7 text-ui text-fg">
            <Checkbox
              checked={understood}
              onCheckedChange={setUnderstood}
              aria-label="I understand, and I’ll use a least-privilege, non-root user."
            />
            I understand, and I’ll use a least-privilege, non-root user.
          </label>
        )}
      </div>
    </Dialog>
  );
};
