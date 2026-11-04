import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import type { SecretView } from '@shared/validation/Secret';

import { useCreateSecret, useDeleteSecret, useUpdateSecret } from '../api/queries';
import { dayMonth, expiryInputValue, expiryIso } from '../logic/format';
import {
  ExpiryField,
  footAlert,
  footMessage,
  issueFor,
  joinNotices,
  TokenField,
  useDeleteFlow,
} from './dialogParts';

/**
 * The GitHub token: add it, or replace it, change its expiry and delete it. A token projects from
 * GitHub still use is refused on delete, and the dialog shows each project the hub names.
 */
export const GitTokenDialog = ({
  token,
  onClose,
}: {
  /** The saved token's view; null adds the first one. */
  readonly token: SecretView | null;
  readonly onClose: () => void;
}): ReactElement => {
  const create = useCreateSecret();
  const update = useUpdateSecret();
  const remove = useDeleteSecret();
  const [value, setValue] = useState('');
  const [expiry, setExpiry] = useState(expiryInputValue(token?.expiresAt ?? null));
  const deletion = useDeleteFlow({
    thing: 'the GitHub token',
    pending: remove.isPending,
    locked: create.isPending || update.isPending,
    error: remove.error,
    onDelete: () => {
      if (token !== null) {
        remove.mutate(token.id, { onSuccess: onClose });
      }
    },
  });
  const pending = create.isPending || update.isPending || remove.isPending;
  const error = token === null ? create.error : update.error;
  const expiryChanged = expiry !== expiryInputValue(token?.expiresAt ?? null);
  const ready = token === null ? value.trim() !== '' : value.trim() !== '' || expiryChanged;
  const save = (): void => {
    if (pending) {
      return;
    }
    if (token === null) {
      create.mutate({ kind: 'git', value, expiresAt: expiryIso(expiry) }, { onSuccess: onClose });
      return;
    }
    update.mutate(
      {
        id: token.id,
        ...(value === '' ? {} : { value }),
        ...(expiryChanged ? { expiresAt: expiryIso(expiry) } : {}),
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={token === null ? 'Add the GitHub token' : 'GitHub token'}
      description={
        token === null
          ? 'Clones every project’s repository, and the hub’s git tools use it for agents’ fetches, pushes, pull requests, issues and CI. Agents never hold the token.'
          : `Git access · saved ${dayMonth(token.updatedAt)}`
      }
      busy={pending}
      footer={
        <>
          {token === null ? null : deletion.button}
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} aria-disabled={pending} onClick={save}>
            {pending ? 'Saving…' : 'Save token'}
          </Button>
        </>
      }
      notice={joinNotices(
        deletion.notice,
        footAlert(footMessage(error, ['value', 'expiresAt'])),
        footAlert(footMessage(remove.error)),
      )}
    >
      <TokenField
        label={token === null ? 'Token' : 'New token'}
        optional={token !== null}
        value={value}
        onChange={setValue}
        error={issueFor(error, 'value')}
        hint={
          token === null
            ? 'A fine-grained token with read access to your repositories. Once saved it is sealed: it can be tested or replaced, never shown again.'
            : 'Left empty, the saved token stays. A new one replaces it and clears its last Test.'
        }
      />
      <ExpiryField value={expiry} onChange={setExpiry} error={issueFor(error, 'expiresAt')} />
    </Dialog>
  );
};
