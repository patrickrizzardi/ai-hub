import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { inBackground } from '@/lib/background';

import type { GroupTools } from './useGroupActions';

const NONE = 'none';
const NEW = 'new';

/* The picker's value: a group, None, or nothing while the seats are in different groups. */
const selectValue = (current: number | null | undefined): string | undefined => {
  if (current === undefined) {
    return undefined;
  }
  return current === null ? NONE : String(current);
};

interface GroupPickerProps {
  /** "Group" for one seat, "Assign to group" for several. */
  readonly label: string;
  readonly seatIds: ReadonlyArray<number>;
  /** The group every one of these seats is in; null when none is; undefined when they differ. */
  readonly current: number | null | undefined;
  readonly tools: GroupTools;
}

/**
 * Puts the selected seats in a group: an existing one, a new one named in a field that opens under
 * the picker, or none. One request, whatever the number of seats. The server's refusal shows under it.
 */
export const GroupPicker = ({ label, seatIds, current, tools }: GroupPickerProps): ReactElement => {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const nameForm = useRef<HTMLFormElement>(null);
  // set while "New group…" was just chosen: the menu closing must not take focus off the name field
  const nameWanted = useRef(false);
  const focusPicker = (): void =>
    picker.current?.querySelector<HTMLElement>('[role=combobox]')?.focus();

  const run = async (work: Promise<string | null>): Promise<boolean> => {
    setPending(true);
    const reason = await work;
    setPending(false);
    setError(reason);
    return reason === null;
  };
  const choose = (value: string): void => {
    if (value === NEW) {
      nameWanted.current = true;
      setCreating(true);
      setError(null);
      return;
    }
    setCreating(false);
    inBackground(run(tools.assign(seatIds, value === NONE ? null : Number(value))));
  };
  const create = async (): Promise<void> => {
    if (await run(tools.createAndAssign(draft, seatIds))) {
      // the form is about to go, so focus goes back to the picker it came from
      focusPicker();
      setCreating(false);
      setDraft('');
    }
  };
  return (
    <div ref={picker} className="grid gap-2.5">
      <Field label={label}>
        {(id) => (
          <Select
            id={id}
            value={selectValue(current)}
            placeholder="Choose a group"
            busy={pending}
            onCloseAutoFocus={(event) => {
              if (nameWanted.current) {
                nameWanted.current = false;
                event.preventDefault();
                nameForm.current?.querySelector<HTMLElement>('input')?.focus();
              }
            }}
            onValueChange={choose}
            options={[
              ...tools.groups.map((group) => ({ value: String(group.id), label: group.name })),
              { value: NEW, label: 'New group…' },
              { value: NONE, label: 'None' },
            ]}
          />
        )}
      </Field>
      {creating ? (
        <form
          ref={nameForm}
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            inBackground(create());
          }}
        >
          <Field label="New group name">
            {(id) => (
              <TextInput
                id={id}
                autoFocus
                value={draft}
                placeholder="Group name"
                onChange={(event) => setDraft(event.target.value)}
              />
            )}
          </Field>
          <div className="flex gap-1.5">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={pending || draft.trim() === ''}
            >
              Create group
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                focusPicker();
                setCreating(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {error === null ? null : <InlineNotice tone="warn">{error}</InlineNotice>}
    </div>
  );
};
