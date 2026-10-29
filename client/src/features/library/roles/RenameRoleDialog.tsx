import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { TextInput } from '@/components/ui/TextInput';

import type { Role } from '../api/types';
import { useRenameRole } from '../api/queries';

/**
 * Renaming a role: one name field. Every agent, rule and runbook with the role keeps it under the
 * new name; a name another role already has (ignoring case) is refused by the server and shown here.
 */
export const RenameRoleDialog = ({
  role,
  onClose,
}: {
  readonly role: Role | null;
  readonly onClose: () => void;
}): ReactElement => {
  const rename = useRenameRole();
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? role?.name ?? '';
  const close = (): void => {
    setTyped(null);
    rename.reset();
    onClose();
  };
  const unchanged = name.trim() === (role?.name ?? '');
  const save = (): void => {
    if (role !== null && !unchanged && name.trim() !== '') {
      rename.mutate({ id: role.id, name }, { onSuccess: close });
    }
  };
  return (
    <Dialog
      open={role !== null}
      onOpenChange={(open) => !open && close()}
      title={`Rename the ${role?.name ?? ''} role`}
      description="Everything with this role keeps it under the new name."
      footer={
        <>
          {rename.isError ? (
            <span role="alert" className="mr-auto text-small text-crit">
              {rename.error.message}
            </span>
          ) : null}
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={rename.isPending || unchanged || name.trim() === ''} onClick={save}>
            {rename.isPending ? 'Saving…' : 'Rename'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="Name">
          {(id) => (
            <TextInput
              id={id}
              value={name}
              onChange={(event) => {
                setTyped(event.target.value);
                rename.reset();
              }}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
};
