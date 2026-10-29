import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Combobox } from '@/components/ui/Combobox';
import { RoleChip } from '@/components/ui/RoleChip';
import { roleNameKey } from '@shared/validation/Role';

import type { Role } from '../api/types';
import { useCreateRole } from '../api/queries';
import { sortRoles } from '../logic/libraryLists';
import { DeleteRoleDialog } from './DeleteRoleDialog';
import { RenameRoleDialog } from './RenameRoleDialog';

/** A role name as the contract stores it: trimmed, inner runs of spaces as one, any case. */
const roleKey = (name: string): string => roleNameKey(name.trim().replaceAll(/\s+/g, ' '));

interface RolePickerProps {
  readonly roles: ReadonlyArray<Role>;
  /** Where each role is used, by id: "3 agents · 6 rules". */
  readonly usage: ReadonlyMap<number, string>;
  readonly selectedIds: ReadonlyArray<number>;
  /** A role was picked, or created and then picked. */
  readonly onPick: (roleId: number) => void;
  readonly onRemove: (roleId: number) => void;
  /** Replaces the chips of the chosen roles, for a picker whose chips mean something else. */
  readonly chips?: ReactNode;
  readonly placeholder?: string;
  readonly id?: string;
  readonly 'aria-label'?: string;
}

/**
 * The one way roles are set: focus lists every role with where it is used, typing filters, and a
 * "Create role" row appears only for a name no role has (ignoring case and spacing). Nothing is
 * free-typed. Each role in the menu can also be renamed, or deleted through its impact dialog.
 */
export const RolePicker = ({
  roles,
  usage,
  selectedIds,
  onPick,
  onRemove,
  chips,
  placeholder = 'Add a role',
  id,
  ...rest
}: RolePickerProps): ReactElement => {
  const createRole = useCreateRole();
  const [deleting, setDeleting] = useState<Role | null>(null);
  const [renaming, setRenaming] = useState<Role | null>(null);
  const sorted = sortRoles(roles);
  const byId = new Map(roles.map((role) => [role.id, role]));
  const defaultChips = sortRoles(
    selectedIds.flatMap((roleId) => {
      const role = byId.get(roleId);
      return role === undefined ? [] : [role];
    }),
  ).map((role) => <RoleChip key={role.id} name={role.name} onRemove={() => onRemove(role.id)} />);

  return (
    <div className="grid gap-1.5">
      <Combobox
        aria-label={rest['aria-label'] ?? 'Add a role'}
        {...(id === undefined ? {} : { id })}
        options={sorted.map((role) => ({
          value: String(role.id),
          label: role.name,
          detail: usage.get(role.id) ?? '',
        }))}
        selected={selectedIds.map(String)}
        chips={chips ?? defaultChips}
        placeholder={placeholder}
        createNoun="role"
        createDetail="new, on nothing yet"
        nameKey={roleKey}
        hint="Type to filter or create · Enter picks the top match"
        onSelect={(value) => {
          const roleId = Number(value);
          if (!selectedIds.includes(roleId)) {
            onPick(roleId);
          }
        }}
        onCreate={(name) =>
          createRole.mutate(name, {
            onSuccess: (role) => onPick(role.id),
          })
        }
        onDeleteOption={(value) => setDeleting(byId.get(Number(value)) ?? null)}
        onRenameOption={(value) => setRenaming(byId.get(Number(value)) ?? null)}
        emptyText="No roles yet. Type a name to create the first one."
      />
      {createRole.isError ? (
        <span role="alert" className="text-small text-crit">
          {createRole.error.message}
        </span>
      ) : null}
      <DeleteRoleDialog role={deleting} onClose={() => setDeleting(null)} />
      <RenameRoleDialog role={renaming} onClose={() => setRenaming(null)} />
    </div>
  );
};
