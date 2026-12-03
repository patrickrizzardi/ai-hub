import type { ReactElement } from 'react';
import { useState } from 'react';

import { DeleteDialog } from '@/features/library/components/DeleteDialog';
import { inBackground } from '@/lib/background';

import type { GroupRemoval } from './useGroupActions';

/* Deleting a group is confirmed first: its seats are ungrouped and stay where they are, and its agents lose the projects it gave them. */
export const RemoveGroupDialog = ({
  removal,
}: {
  readonly removal: GroupRemoval;
}): ReactElement => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { group, seatCount } = removal;
  return (
    <DeleteDialog
      open={group !== null}
      onOpenChange={(open) => {
        if (!open) {
          removal.cancel();
          setError(null);
        }
      }}
      title={`Delete the ${group?.name ?? ''} group?`}
      description={`This deletes the group and its box. Its ${seatCount} ${seatCount === 1 ? 'seat is' : 'seats are'} ungrouped and ${seatCount === 1 ? 'stays' : 'stay'} where ${seatCount === 1 ? 'it is' : 'they are'}. The agents in the group lose the projects linked to it, except projects attached to them directly. The seats and their agents are not deleted. This cannot be undone.`}
      pending={pending}
      error={error}
      onConfirm={() => {
        setPending(true);
        inBackground(
          removal.confirm().then((reason) => {
            setPending(false);
            setError(reason);
          }),
        );
      }}
    />
  );
};
