import type { ReactElement } from 'react';
import { useState } from 'react';

import type { AttachmentView, EnvValueKind } from '@shared/validation/ServiceAttachment';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';

import { Hint } from '../../secrets/components/dialogParts';
import type { EditDraft, Placed } from '../logic/edit';
import { addableKinds, nameOf, previewFor, takesDatabase } from '../logic/edit';
import { carriesLabel } from '../logic/variables';
import type { VariableRow } from './VariablesTable';
import { VariablesTable } from './VariablesTable';

/*
 * The variables of an attachment in the edit dialog (docs/mockups/services/EditAttachment): each
 * one's name can change; the attachment's own six (or three) cannot be removed or change what they
 * carry, and the extras (the ones the Secrets page's "From a service" adds) can be removed. A new
 * extra is added from the form under the table, and sits in the table, removable, until the edit is
 * saved.
 */

/** The databases a new variable can name: the attachment's, minus any being dropped, plus new ones. */
const databasesOf = (attachment: AttachmentView, draft: EditDraft): Array<string> => [
  ...attachment.databases.filter((name) => !draft.removedDatabases.includes(name)),
  ...draft.addedDatabases.map((name) => name.trim()).filter((name) => name !== ''),
];

const AddForm = ({
  attachment,
  draft,
  onAdd,
  onCancel,
}: {
  readonly attachment: AttachmentView;
  readonly draft: EditDraft;
  readonly onAdd: (variable: {
    envName: string;
    carries: EnvValueKind;
    database: string | null;
  }) => void;
  readonly onCancel: () => void;
}): ReactElement => {
  const kinds = addableKinds(attachment).filter((kind) => kind !== 'password');
  const databases = databasesOf(attachment, draft);
  const [envName, setEnvName] = useState('');
  const [carries, setCarries] = useState<EnvValueKind>(
    kinds.includes('url') ? 'url' : (kinds[0] ?? 'host'),
  );
  const [database, setDatabase] = useState<string | null>(null);
  const chosen = databases.includes(database ?? '') ? database : (databases[0] ?? null);
  return (
    <div className="grid gap-2.5 rounded-control bg-surface p-3 ring-1 ring-line ring-inset">
      <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-2.5 max-sm:grid-cols-1">
        <label className="grid gap-[7px] text-label font-medium text-dim">
          Variable
          <TextInput
            value={envName}
            onChange={(event) => setEnvName(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-label"
          />
        </label>
        <div className="grid gap-[7px]">
          <span className="text-label leading-[1.2] font-medium text-dim">Carries</span>
          <Select
            aria-label="Carries"
            options={kinds.map((kind) => ({ value: kind, label: carriesLabel[kind] }))}
            value={carries}
            onValueChange={(value) => setCarries(kinds.find((kind) => kind === value) ?? carries)}
          />
        </div>
      </div>
      {takesDatabase(carries) && databases.length > 1 ? (
        <div className="grid gap-[7px]">
          <span className="text-label leading-[1.2] font-medium text-dim">Of database</span>
          <Select
            aria-label="Of database"
            options={databases.map((name) => ({ value: name, label: name }))}
            value={chosen ?? undefined}
            onValueChange={setDatabase}
          />
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" className="max-sm:min-h-11" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="max-sm:min-h-11"
          disabled={envName.trim() === ''}
          onClick={() =>
            onAdd({
              envName: envName.trim(),
              carries,
              database: takesDatabase(carries) ? chosen : null,
            })
          }
        >
          Add variable
        </Button>
      </div>
    </div>
  );
};

export const EditVariables = ({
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
  const [adding, setAdding] = useState(false);
  const removing = new Set(draft.removedVariables);
  const rows: Array<VariableRow> = [
    ...attachment.env
      .filter((entry) => !removing.has(entry.id))
      .map((entry): VariableRow => ({
        key: `entry-${entry.id}`,
        carries: entry.carries,
        detail: entry.isDefault ? null : entry.database,
        name: nameOf(entry, draft.renames),
        inputLabel: entry.isDefault
          ? `${carriesLabel[entry.carries]} variable`
          : `${carriesLabel[entry.carries]} variable ${entry.envName}`,
        preview: entry.preview,
        error: placed.entries.get(entry.id) ?? null,
        onRename: (name) => onChange({ ...draft, renames: { ...draft.renames, [entry.id]: name } }),
        ...(entry.isDefault
          ? {}
          : {
              remove: {
                label: `Remove variable ${entry.envName}`,
                onRemove: () =>
                  onChange({ ...draft, removedVariables: [...draft.removedVariables, entry.id] }),
              },
            }),
      })),
    ...draft.addedVariables.map((variable, index): VariableRow => ({
      key: `new-${index}`,
      carries: variable.carries,
      detail: takesDatabase(variable.carries)
        ? (variable.database ?? attachment.databases[0] ?? null)
        : null,
      name: variable.envName,
      inputLabel: `New ${carriesLabel[variable.carries]} variable ${index + 1}`,
      preview: previewFor(
        attachment,
        variable.carries,
        variable.database ?? attachment.databases[0] ?? null,
      ),
      error: placed.variables.get(index) ?? null,
      onRename: (name) =>
        onChange({
          ...draft,
          addedVariables: draft.addedVariables.map((held, at) =>
            at === index ? { ...held, envName: name } : held,
          ),
        }),
      remove: {
        label: `Remove new variable ${variable.envName}`,
        onRemove: () =>
          onChange({
            ...draft,
            addedVariables: draft.addedVariables.filter((_held, at) => at !== index),
          }),
      },
    })),
  ];
  return (
    <div className="grid gap-[7px]">
      <span className="text-label leading-none font-medium text-dim">Environment variables</span>
      <VariablesTable rows={rows} />
      {adding ? (
        <AddForm
          attachment={attachment}
          draft={draft}
          onCancel={() => setAdding(false)}
          onAdd={(variable) => {
            onChange({
              ...draft,
              addedVariables: [...draft.addedVariables, { ...variable, label: null }],
            });
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label font-medium text-acc hover:text-acc-2 max-sm:min-h-11"
        >
          <Icon name="plus" size={12} />
          Add a variable
        </button>
      )}
      <Hint>
        The names are yours to change; the values come from the service when a session starts, and
        the host and port are the ones inside the sandbox. The password is generated and sealed:
        nobody sees it, and it is masked in transcripts and logs. The attachment’s own variables
        stay with it; ones added here, or from a service on the Secrets page, can be removed.
      </Hint>
      {attachment.notes.map((note) => (
        <Hint key={note}>{note}</Hint>
      ))}
    </div>
  );
};
