import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { describeFailure } from '@/lib/failure';

import { useDeleteServer } from '../api/queries';
import type { ServerRow } from '../api/types';
import { loginOf } from '../logic/serverState';

/**
 * Delete a server (1f). Irreversible, so it names the server and says what goes and what stays. A
 * refusal stays in the dialog with the hub's words and the button turns into Try again.
 */
export const DeleteServerDialog = ({
  server,
  onClose,
}: {
  readonly server: ServerRow;
  readonly onClose: () => void;
}): ReactElement => {
  const remove = useDeleteServer();
  let confirmLabel = 'Delete server';
  if (remove.isPending) {
    confirmLabel = 'Deleting…';
  } else if (remove.isError) {
    confirmLabel = 'Try again';
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`Delete ${server.name}?`}
      busy={remove.isPending}
      footer={
        <>
          <Button variant="secondary" disabled={remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger-solid"
            disabled={remove.isPending}
            onClick={() => remove.mutate(server.id, { onSuccess: onClose })}
          >
            {confirmLabel}
          </Button>
        </>
      }
      notice={
        remove.isError ? (
          <div
            role="alert"
            className="rounded-control bg-crit-wash px-3 py-2.5 text-ui leading-normal text-prose ring-1 ring-crit-edge ring-inset"
          >
            <b className="font-medium text-fg">Not deleted.</b> The hub answered “
            {describeFailure(remove.error).message}”.
          </div>
        ) : undefined
      }
    >
      <p className="m-0 text-ui leading-normal text-prose">
        Removes <b className="font-medium text-fg">{server.name}</b> ({loginOf(server)}) and its
        key. Agents lose their access to it at once; a command still running there is interrupted.
        Its log entries stay.
      </p>
      <p className="m-0 text-ui leading-normal text-prose">
        This can’t be undone. To use the server again, add it and set its key again.
      </p>
    </Dialog>
  );
};
