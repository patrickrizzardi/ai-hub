import type { ReactElement } from 'react';
import { useId } from 'react';

import type { EnvValueKind } from '@shared/validation/ServiceAttachment';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FieldTable } from '@/components/ui/FieldTable';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import { FieldError } from '../../secrets/components/dialogParts';
import { carriesLabel, isPassword } from '../logic/variables';

/*
 * The variables of an attachment as a table (docs/mockups/services/AttachDialog and
 * EditAttachment): what each carries, its name to change, and what it reads in a session. The
 * password rows (the project's and the instance's admin) have no value to show: the hub makes it and seals it. A row can offer a remove button
 * (an extra variable in the edit dialog), kept in the value column so every row's input lines up.
 */

/** What the password rows' value means, as the attach and edit dialogs say it under the table. */
export const passwordLine =
  'The passwords are made by the hub: you won’t see them again. The agent can read them in its session; they are masked in transcripts and logs.';

export interface VariableRow {
  readonly key: string;
  readonly carries: EnvValueKind;
  /** Under the kind: which database an extra carries. */
  readonly detail?: string | null;
  readonly name: string;
  /** Names the input; two rows can carry the same kind, so it says which. */
  readonly inputLabel: string;
  readonly preview: string | null;
  readonly error: string | null;
  readonly onRename: (name: string) => void;
  /** Present on a row the owner can remove: the button's name, and what it does. */
  readonly remove?: { readonly label: string; readonly onRemove: () => void };
  /**
   * Marked to be removed when the edit is saved: the name is struck through and the button says
   * Keep, as a database marked for dropping does.
   */
  readonly removed?: { readonly label: string; readonly onKeep: () => void };
}

/** The value column of one variable: what it reads in a session, or the sealed password. */
const SessionValue = ({
  carries,
  preview,
}: {
  readonly carries: EnvValueKind;
  readonly preview: string | null;
}): ReactElement =>
  isPassword(carries) ? (
    <span className="flex items-center gap-2 text-label text-prose">
      <Icon name="lock" size={12} className="text-dim" />
      Made by the hub
      <Badge tone="strong" size="sm">
        Sealed
      </Badge>
    </span>
  ) : (
    <span className="font-mono text-meta leading-[1.45] [overflow-wrap:anywhere] text-prose">
      {preview ?? ''}
    </span>
  );

const tableColumns = 'grid-cols-[96px_minmax(0,1fr)_minmax(0,1fr)] max-[760px]:grid-cols-1';

const Row = ({ row }: { readonly row: VariableRow }): ReactElement => {
  const errorId = useId();
  return (
    <div
      role="row"
      className={`grid items-start border-t border-line bg-bg first:border-t-0 max-[760px]:gap-1.5 max-[760px]:px-3 max-[760px]:py-2.5 ${tableColumns}`}
    >
      <span
        role="rowheader"
        className="grid px-3 pt-[13px] text-label leading-normal text-dim max-[760px]:p-0 max-[760px]:text-small max-[760px]:font-medium"
      >
        {carriesLabel[row.carries]}
        {row.detail === undefined || row.detail === null ? null : (
          <span className="font-mono text-meta leading-[1.35] [overflow-wrap:anywhere]">
            {row.detail}
          </span>
        )}
      </span>
      <span role="cell" className="grid gap-1.5 py-1.5 pr-1.5 max-[760px]:p-0">
        <TextInput
          aria-label={row.inputLabel}
          value={row.name}
          onChange={(event) => row.onRename(event.target.value)}
          readOnly={row.removed !== undefined}
          spellCheck={false}
          autoComplete="off"
          className={cx(
            'px-[9px]! py-1.5! font-mono text-label! leading-normal!',
            row.removed !== undefined && 'text-dim line-through',
          )}
          aria-invalid={row.error === null ? undefined : true}
          aria-describedby={row.error === null ? undefined : errorId}
        />
        <FieldError message={row.error} id={errorId} />
      </span>
      <span
        role="cell"
        className="flex items-start justify-between gap-2 pt-3 pr-3 pb-2 pl-1.5 max-[760px]:p-0"
      >
        <SessionValue carries={row.carries} preview={row.preview} />
        {row.removed === undefined ? null : (
          <Button
            variant="ghost"
            size="sm"
            aria-label={row.removed.label}
            className="-my-1.5 -mr-1.5 flex-none max-sm:min-h-11"
            onClick={row.removed.onKeep}
          >
            Keep
          </Button>
        )}
        {row.remove === undefined || row.removed !== undefined ? null : (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={row.remove.label}
            className="-my-1.5 -mr-1.5 flex-none max-sm:size-11"
            onClick={row.remove.onRemove}
          >
            <Icon name="close" size={12} />
          </Button>
        )}
      </span>
    </div>
  );
};

export const VariablesTable = ({
  rows,
}: {
  readonly rows: ReadonlyArray<VariableRow>;
}): ReactElement => (
  <FieldTable aria-label="Environment variables">
    <div role="row" className={`grid bg-surface max-[760px]:hidden ${tableColumns}`}>
      {['Gives', 'Variable', 'Value in a session'].map((name) => (
        <span key={name} role="columnheader" className="px-3 py-2 text-small font-medium text-dim">
          {name}
        </span>
      ))}
    </div>
    {rows.map((row) => (
      <Row key={row.key} row={row} />
    ))}
  </FieldTable>
);
