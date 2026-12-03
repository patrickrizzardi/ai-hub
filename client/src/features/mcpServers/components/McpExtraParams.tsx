import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';

import { OptionalMark } from './OptionalMark';
import { FieldError, Hint } from '../../secrets/components/dialogParts';
import type { ExtraParamRow } from '../logic/mcpDraft';
import type { OauthErrors } from '../logic/oauthErrors';

const rowGrid = 'grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_36px] gap-1.5';
const phoneTall = 'max-sm:min-h-10';

/**
 * Extra authorize parameters as rows of a name and a value, for a provider that needs more than
 * scopes (Google: access_type=offline). A row with no name is dropped on save; a name used twice,
 * or one the hub refuses, errors at its row.
 */
export const McpExtraParams = ({
  rows,
  errors,
  onAdd,
  onChange,
  onRemove,
}: {
  readonly rows: ReadonlyArray<ExtraParamRow>;
  readonly errors: OauthErrors;
  readonly onAdd: () => void;
  readonly onChange: (
    rowId: number,
    change: Partial<Pick<ExtraParamRow, 'name' | 'value'>>,
  ) => void;
  readonly onRemove: (rowId: number) => void;
}): ReactElement => (
  <Field
    label={
      <>
        Extra authorize parameters <OptionalMark />
      </>
    }
    group
  >
    {() => (
      <>
        <div className="grid gap-1.5">
          {rows.length === 0 ? null : (
            <div className={`${rowGrid} text-small text-dim`}>
              <span>Name</span>
              <span>Value</span>
              <span />
            </div>
          )}
          {rows.map((row, position) => {
            const problem =
              errors.extraParam(row.name.trim()) ??
              (errors.duplicateRowIds.has(row.rowId)
                ? `“${row.name.trim()}” is already set above. Each name goes once.`
                : null);
            return (
              <div key={row.rowId} className="grid gap-1.5">
                <div className={rowGrid}>
                  <TextInput
                    value={row.name}
                    aria-label={`Parameter ${position + 1} name`}
                    aria-invalid={problem === null ? undefined : true}
                    className={`font-mono text-ui ${phoneTall}`}
                    autoCapitalize="off"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => onChange(row.rowId, { name: event.target.value })}
                  />
                  <TextInput
                    value={row.value}
                    aria-label={`Parameter ${position + 1} value`}
                    className={`font-mono text-ui ${phoneTall}`}
                    autoCapitalize="off"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => onChange(row.rowId, { value: event.target.value })}
                  />
                  <Button
                    variant="ghost"
                    iconOnly
                    className="max-sm:h-10"
                    aria-label={`Remove parameter ${position + 1}${row.name.trim() === '' ? '' : `, ${row.name.trim()}`}`}
                    onClick={() => onRemove(row.rowId)}
                  >
                    <Icon name="close" size={14} />
                  </Button>
                </div>
                <FieldError message={problem} marked />
              </div>
            );
          })}
          <div>
            <Button variant="ghost" size="sm" className="max-sm:min-h-11" onClick={onAdd}>
              + Add parameter
            </Button>
          </div>
        </div>
        <Hint>
          Added to the sign-in address as they are, for a provider that needs more than scopes.
        </Hint>
      </>
    )}
  </Field>
);
