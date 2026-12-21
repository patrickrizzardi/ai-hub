import type { ReactElement } from 'react';
import { useRef } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';

import type { ArtifactShare } from './api';
import { useRevokeShare } from './api';

interface RevokeDialogProps {
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly share: ArtifactShare;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRevoked: (share: ArtifactShare) => void;
}

export const RevokeDialog = ({
  artifactId,
  artifactTitle,
  share,
  open,
  onOpenChange,
  onRevoked,
}: RevokeDialogProps): ReactElement => {
  const revoke = useRevokeShare(artifactId, share.id);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) revoke.reset();
        onOpenChange(next);
      }}
      title={`Revoke the link to “${artifactTitle}”?`}
      size="narrow"
      alert
      focusOn={() => cancel.current}
      busy={revoke.isPending}
      footer={
        <>
          <Button
            variant="secondary"
            size="sm"
            ref={cancel}
            disabled={revoke.isPending}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            variant="danger-solid"
            size="sm"
            aria-disabled={revoke.isPending}
            onClick={() => {
              if (!revoke.isPending) {
                revoke.mutate(undefined, { onSuccess: onRevoked });
              }
            }}
          >
            {revoke.isError ? 'Try again' : 'Revoke link'}
          </Button>
        </>
      }
    >
      <p className="m-0 text-ui leading-relaxed text-prose">
        The link stops working at once for everyone who has it: they see “This link doesn’t work”. A
        revoked link can’t be turned back on. Sharing again makes a new link with a new address.
      </p>
      {revoke.isError ? (
        <p role="alert" className="m-0 flex gap-1.5 text-small leading-normal text-crit">
          <Icon name="warn" size={13} className="mt-px flex-none" />
          <span>
            <b className="font-semibold">Not revoked: {revoke.error.message}</b> The link still
            works. Try again.
          </span>
        </p>
      ) : null}
    </Dialog>
  );
};
