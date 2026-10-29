import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';

interface DeleteDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** "Delete the executor agent?" */
  readonly title: string;
  /** What goes with it and what it affects; always ends by saying it cannot be undone. */
  readonly description: string;
  readonly pending: boolean;
  /** The server's refusal, shown in the foot beside the buttons. */
  readonly error: string | null;
  readonly onConfirm: () => void;
}

/** The confirm every Library delete goes through: Cancel, and a danger button that deletes. */
export const DeleteDialog = ({
  open,
  onOpenChange,
  title,
  description,
  pending,
  error,
  onConfirm,
}: DeleteDialogProps): ReactElement => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title={title}
    description={description}
    footer={
      <>
        {error === null ? null : (
          <span role="alert" className="mr-auto text-small text-crit">
            {error}
          </span>
        )}
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button variant="danger" disabled={pending} onClick={onConfirm}>
          {pending ? 'Deleting…' : 'Delete'}
        </Button>
      </>
    }
  >
    <span />
  </Dialog>
);
