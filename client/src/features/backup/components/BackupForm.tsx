import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import type { SaveStatus } from '@/components/ui/SaveState';
import { SaveState } from '@/components/ui/SaveState';
import { TextInput } from '@/components/ui/TextInput';
import type { BackupView } from '@shared/validation/Backup';
import { BACKUP_DEFAULT_RETENTION_DAYS } from '@shared/validation/Backup';

import {
  FieldError,
  Hint,
  footAlert,
  footMessage,
  issueFor,
} from '../../secrets/components/dialogParts';
import { useUpdateBackup } from '../api/queries';
import type { BackupDraft } from '../logic/backupDraft';
import { draftOf, patchOf } from '../logic/backupDraft';
import { BackupKeyField } from './BackupKeyField';

/** The paths a BackupPatch issue can name that this form shows at a field. */
const shownPaths = [
  'endpointUrl',
  'region',
  'bucket',
  'keyPrefix',
  'accessKeyId',
  'secretAccessKey',
  'runTime',
  'retentionDays',
];

const Group = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div role="group" aria-label={title}>
    <div className="flex h-[34px] items-center border-b border-line bg-surface px-4 text-label font-semibold text-prose">
      {title}
    </div>
    <div className="grid gap-4 p-4 sm:grid-cols-2">{children}</div>
  </div>
);

/** One line of text the hub checks, with its refusal and a hint under it. */
const TextField = ({
  label,
  value,
  onChange,
  error,
  hint,
  placeholder,
  optional = false,
  wide = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | null;
  readonly hint: string;
  readonly placeholder: string;
  readonly optional?: boolean;
  /** Spans both columns. */
  readonly wide?: boolean;
}): ReactElement => (
  <div className={wide ? 'sm:col-span-2' : undefined}>
    <Field label={label} optional={optional}>
      {(id) => (
        <>
          <TextInput
            id={id}
            value={value}
            className="font-mono text-ui"
            placeholder={placeholder}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? undefined : `${id}-note`}
            onChange={(event) => onChange(event.target.value)}
          />
          <FieldError id={`${id}-note`} message={error} />
          <Hint>{hint}</Hint>
        </>
      )}
    </Field>
  </div>
);

/**
 * The backup settings as a form that edits its own draft, copied from the hub's view when the form
 * opens: a later push of the last run changes the view and never what was typed. Save sends a PATCH
 * of only the fields that differ; the hub's answer replaces the cached view (api/queries.ts), and
 * the draft starts again from it, both keys empty. The hub's refusal shows at the field it names.
 */
export const BackupForm = ({ view }: { readonly view: BackupView }): ReactElement => {
  const [draft, setDraft] = useState<BackupDraft>(() => draftOf(view));
  const [localRetentionError, setLocalRetentionError] = useState<string | null>(null);
  const update = useUpdateBackup();
  const { patch, retentionError } = patchOf(view, draft);

  const edit = (next: Partial<BackupDraft>): void => {
    if (update.isError) {
      update.reset();
    }
    setLocalRetentionError(null);
    setDraft((previous) => ({ ...previous, ...next }));
  };

  const save = (): void => {
    if (update.isPending) {
      return;
    }
    if (retentionError !== null) {
      setLocalRetentionError(retentionError);
      return;
    }
    if (patch === null) {
      return;
    }
    update.mutate(patch, {
      onSuccess: (saved) => {
        // the saved keys leave this page's state with the answer: the view says only "set"
        update.reset();
        setDraft(draftOf(saved));
      },
    });
  };

  const { error } = update;
  const fieldError = (path: string): string | null => issueFor(error, path);
  const foot = footMessage(error, shownPaths);
  let status: SaveStatus = patch === null ? 'saved' : 'unsaved';
  if (update.isPending) {
    status = 'saving';
  } else if (update.isError) {
    status = 'error';
  }

  return (
    <form
      aria-label="Backup settings"
      className="overflow-hidden rounded-control border border-line bg-panel"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Group title="Bucket">
        <TextField
          wide
          label="Endpoint URL"
          value={draft.endpointUrl}
          onChange={(endpointUrl) => edit({ endpointUrl })}
          error={fieldError('endpointUrl')}
          placeholder="https://nyc3.digitaloceanspaces.com"
          hint="If your provider's endpoint starts with the bucket name, like https://my-bucket.nyc3.digitaloceanspaces.com, remove the bucket name so it looks like https://nyc3.digitaloceanspaces.com, and put my-bucket in Bucket."
        />
        <TextField
          label="Region"
          value={draft.region}
          onChange={(region) => edit({ region })}
          error={fieldError('region')}
          placeholder="nyc3"
          hint="Such as nyc3 or eu-west-1."
        />
        <TextField
          label="Bucket"
          value={draft.bucket}
          onChange={(bucket) => edit({ bucket })}
          error={fieldError('bucket')}
          placeholder="ai-hub-backups"
          hint="Lowercase letters, digits and hyphens, no dots."
        />
        <TextField
          wide
          optional
          label="Key prefix"
          value={draft.keyPrefix}
          onChange={(keyPrefix) => edit({ keyPrefix })}
          error={fieldError('keyPrefix')}
          placeholder="hub/"
          hint="A folder in the bucket for the backups. Empty is the bucket's root."
        />
      </Group>
      <div className="border-t border-line">
        <Group title="Keys">
          <BackupKeyField
            label="Access key id"
            isSet={view.accessKeyIdSet}
            draft={draft.accessKeyId}
            onChange={(accessKeyId) => edit({ accessKeyId })}
            error={fieldError('accessKeyId')}
          />
          <BackupKeyField
            label="Secret access key"
            isSet={view.secretAccessKeySet}
            draft={draft.secretAccessKey}
            onChange={(secretAccessKey) => edit({ secretAccessKey })}
            error={fieldError('secretAccessKey')}
          />
        </Group>
      </div>
      <div className="border-t border-line">
        <Group title="Schedule">
          <TextField
            label="Daily run time (UTC)"
            value={draft.runTime}
            onChange={(runTime) => edit({ runTime })}
            error={fieldError('runTime')}
            placeholder="03:00"
            hint="24-hour time in UTC, HH:MM."
          />
          <TextField
            label="Retention (days)"
            value={draft.retentionDays}
            onChange={(retentionDays) => edit({ retentionDays })}
            error={fieldError('retentionDays') ?? localRetentionError}
            placeholder={String(BACKUP_DEFAULT_RETENTION_DAYS)}
            hint={`How long a backup is kept. Default ${BACKUP_DEFAULT_RETENTION_DAYS}.`}
          />
        </Group>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
        <div className="grid gap-1.5">
          <SaveState status={status} />
          {footAlert(foot)}
        </div>
        <Button type="submit" aria-disabled={update.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
};
