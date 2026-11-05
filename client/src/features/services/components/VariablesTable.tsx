import type { ReactElement } from 'react';

import type { EnvValueKind } from '@shared/validation/ServiceAttachment';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FieldTable } from '@/components/ui/FieldTable';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';

import { FieldError } from '../../secrets/components/dialogParts';
import { carriesLabel } from '../logic/variables';

/*
 * The variables of an attachment as a table (docs/mockups/services/AttachDialog and
 * EditAttachment): what each carries, its name to change, and what it reads in a session. The
 * password row has no value to show: the hub makes it and seals it. A row can offer a remove button
 * (an extra variable in the edit dialog), kept in the value column so every row's input lines up.
 */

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
}

/** The value column of one variable: what it reads in a session, or the sealed password. */
const SessionValue = ({
  carries,
  preview,
}: {
  readonly carries: EnvValueKind;
  readonly preview: string | null;
}): ReactElement =>
  carries === 'password' ? (
    <span className="flex items-center gap-2 text-ui text-prose">
      <Icon name="lock" size={12} className="text-dim" />
      Made by the hub
      <Badge tone="strong" size="sm">
        Sealed
      </Badge>
    </span>
  ) : (
    <span className="font-mono text-label leading-[1.55] [overflow-wrap:anywhere] text-prose">
      {preview ?? ''}
    </span>
  );

const tableColumns = 'grid-cols-[76px_minmax(0,1fr)_minmax(0,1fr)] max-[760px]:grid-cols-1';

export const VariablesTable = ({
  rows,
}: {
  readonly rows: ReadonlyArray<VariableRow>;
}): ReactElement => (
  <FieldTable aria-label="Environment variables">
    <div role="row" className={`grid bg-surface max-[760px]:hidden ${tableColumns}`}>
      {['Carries', 'Variable', 'Value in a session'].map((name) => (
        <span key={name} role="columnheader" className="px-3 py-2 text-small font-medium text-dim">
          {name}
        </span>
      ))}
    </div>
    {rows.map((row) => (
      <div
        key={row.key}
        role="row"
        className={`grid items-start border-t border-line-solid bg-panel first:border-t-0 ${tableColumns}`}
      >
        <span
          role="rowheader"
          className="grid px-3 pt-[15px] pb-2 text-ui leading-normal text-dim max-[760px]:pt-2.5 max-[760px]:pb-0"
        >
          {carriesLabel[row.carries]}
          {row.detail === undefined || row.detail === null ? null : (
            <span className="font-mono text-meta leading-[1.35] [overflow-wrap:anywhere]">
              {row.detail}
            </span>
          )}
        </span>
        <span role="cell" className="grid gap-1.5 px-2 py-2 max-[760px]:px-3">
          <TextInput
            aria-label={row.inputLabel}
            value={row.name}
            onChange={(event) => row.onRename(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-label"
            aria-invalid={row.error === null ? undefined : true}
          />
          <FieldError message={row.error} />
        </span>
        <span
          role="cell"
          className="flex items-start justify-between gap-2 px-3 pt-[13px] pb-2 max-[760px]:pt-0 max-[760px]:pb-3"
        >
          <SessionValue carries={row.carries} preview={row.preview} />
          {row.remove === undefined ? null : (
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
    ))}
  </FieldTable>
);
