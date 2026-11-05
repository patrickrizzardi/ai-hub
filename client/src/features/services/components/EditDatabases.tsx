import type { ReactElement } from 'react';
import { useId, useRef } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { changeThenFocus, namedIn } from '@/lib/focus';

import { FieldError, Hint } from '../../secrets/components/dialogParts';
import type { EditDraft, Placed } from '../logic/edit';
import { carriedLine, carriersOf } from '../logic/edit';

/*
 * The databases of an attachment in the edit dialog (docs/mockups/services/EditAttachment). The ones
 * it has are fixed names: the first is the one its default variables carry, so it has no remove
 * control; each other has one that marks it to be dropped when the edit is saved, and says at once
 * when a variable still carries it, which the hub would refuse. New names are typed in rows of their
 * own.
 */

const MAX_DATABASES = 8;

const fixedReason =
  'The default variables carry the first database, so it stays. Remove the attachment to drop it.';

/** The first database's remove control, which can never be pressed, and why. */
const FixedRemove = ({ name }: { readonly name: string }): ReactElement => (
  <Tooltip content={fixedReason}>
    <span
      role="button"
      tabIndex={0}
      aria-disabled="true"
      aria-label={`Drop ${name}, unavailable`}
      aria-description={fixedReason}
      className="inline-flex rounded-control max-sm:size-11 max-sm:items-center max-sm:justify-center"
    >
      <Button variant="ghost" size="sm" iconOnly disabled aria-hidden="true" tabIndex={-1}>
        <Icon name="close" size={12} />
      </Button>
    </span>
  </Tooltip>
);

const removeButton = 'max-sm:size-11';

const ExistingRow = ({
  attachment,
  draft,
  name,
  index,
  placed,
  onChange,
}: {
  readonly attachment: AttachmentView;
  readonly draft: EditDraft;
  readonly name: string;
  readonly index: number;
  readonly placed: Placed;
  readonly onChange: (draft: EditDraft) => void;
}): ReactElement => {
  const marked = draft.removedDatabases.includes(name);
  const carriers = marked ? carriersOf(attachment, draft, name) : [];
  const refusal = placed.removedDatabases.get(name) ?? null;
  const errorId = useId();
  const error = carriers.length > 0 ? carriedLine(name, carriers) : refusal;
  const toggle = (): void =>
    onChange({
      ...draft,
      removedDatabases: marked
        ? draft.removedDatabases.filter((held) => held !== name)
        : [...draft.removedDatabases, name],
    });
  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-1.5">
        <TextInput
          aria-label={`Database ${index + 1}`}
          value={name}
          readOnly
          spellCheck={false}
          className={`font-mono text-ui ${marked ? 'text-dim line-through' : ''}`}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : errorId}
        />
        {index === 0 ? (
          <FixedRemove name={name} />
        ) : (
          <Button
            variant="ghost"
            size="sm"
            iconOnly={!marked}
            aria-label={marked ? `Keep ${name}` : `Drop ${name}`}
            className={marked ? 'max-sm:min-h-11' : removeButton}
            onClick={toggle}
          >
            {marked ? 'Keep' : <Icon name="close" size={12} />}
          </Button>
        )}
      </div>
      <FieldError message={error} id={errorId} />
      {index === 0 ? <Hint>It stays; remove the attachment to drop it.</Hint> : null}
      {marked && carriers.length === 0 && refusal === null ? (
        <Hint>
          Dropped when you save, with its scratch databases{' '}
          <code className="font-mono">{name}_*</code>
          {attachment.scope === 'session' ? ' and every session’s copy' : ''}.
        </Hint>
      ) : null}
    </div>
  );
};

/** The databases field: the ones the attachment has, the ones being added, and Add a database. */
export const EditDatabases = ({
  attachment,
  draft,
  placed,
  onChange,
}: {
  readonly attachment: AttachmentView;
  readonly draft: EditDraft;
  readonly placed: Placed;
  readonly onChange: (draft: EditDraft) => void;
}): ReactElement => {
  const total = attachment.databases.length + draft.addedDatabases.length;
  const list = useRef<HTMLDivElement>(null);
  const errorBase = useId();
  const newName = (index: number): string => `New database ${index + 1}`;
  return (
    <Field label="Databases" group>
      {() => (
        <>
          <div ref={list} className="grid gap-2">
            {attachment.databases.map((name, index) => (
              <ExistingRow
                key={name}
                attachment={attachment}
                draft={draft}
                name={name}
                index={index}
                placed={placed}
                onChange={onChange}
              />
            ))}
            {draft.addedDatabases.map((name, index) => {
              const error = placed.addedDatabases.get(index) ?? null;
              const errorId = `${errorBase}-${index}`;
              return (
                <div key={index} className="grid gap-1">
                  <div className="flex items-center gap-1.5">
                    <TextInput
                      aria-label={newName(index)}
                      value={name}
                      onChange={(event) =>
                        onChange({
                          ...draft,
                          addedDatabases: draft.addedDatabases.map((held, at) =>
                            at === index ? event.target.value : held,
                          ),
                        })
                      }
                      spellCheck={false}
                      autoComplete="off"
                      className="font-mono text-ui"
                      aria-invalid={error === null ? undefined : true}
                      aria-describedby={error === null ? undefined : errorId}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      aria-label={`Remove new database ${name === '' ? index + 1 : name}`}
                      className={removeButton}
                      onClick={() =>
                        changeThenFocus(
                          () =>
                            onChange({
                              ...draft,
                              addedDatabases: draft.addedDatabases.filter(
                                (_held, at) => at !== index,
                              ),
                            }),
                          // the new row that moved into this place, else the one above, else the
                          // last database the attachment has
                          () =>
                            index < draft.addedDatabases.length - 1 || index > 0
                              ? namedIn(
                                  list.current,
                                  newName(Math.min(index, draft.addedDatabases.length - 2)),
                                )
                              : namedIn(list.current, `Database ${attachment.databases.length}`),
                        )
                      }
                    >
                      <Icon name="close" size={12} />
                    </Button>
                  </div>
                  <FieldError message={error} id={errorId} />
                </div>
              );
            })}
          </div>
          {total < MAX_DATABASES ? (
            <button
              type="button"
              onClick={() =>
                changeThenFocus(
                  () => onChange({ ...draft, addedDatabases: [...draft.addedDatabases, ''] }),
                  () => namedIn(list.current, newName(draft.addedDatabases.length)),
                )
              }
              className="flex w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label font-medium text-acc hover:text-acc-2 max-sm:min-h-11"
            >
              <Icon name="plus" size={12} />
              Add a database
            </button>
          ) : null}
          <Hint>
            Lowercase letters, digits and underscores, starting with a letter; the first is the one
            the variables carry.{' '}
            {attachment.scope === 'session'
              ? 'A name added here is made for each session when it starts.'
              : 'A name added here is made on the service when you save.'}{' '}
            Dropping one deletes it, so a variable that carries it is removed first.
          </Hint>
        </>
      )}
    </Field>
  );
};
