import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import type { AttachmentView, EnvValueKind } from '@shared/validation/ServiceAttachment';

import { Badge } from '@/components/ui/Badge';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { fieldSurface } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import type { ApiError } from '../../library/api/http';
import { useEditAttachment } from '../../services/api/attachments';
import { useAllAttachments } from '../../services/api/queries';
import { addableKinds, previewFor, takesDatabase } from '../../services/logic/edit';
import { carriesLabel, isPassword } from '../../services/logic/variables';
import { Hint } from './dialogParts';

/*
 * "Value from: From a service" in the Add a project secret dialog (docs/mockups/services/
 * SecretFromService): the variable follows one of the project's attachments, so it stays right
 * after a wipe or a restart. Saving adds it to that attachment as an extra variable (PATCH
 * /service-attachments/:id), which the Secrets lists then show read-only, tagged with its source.
 * The owner picks the attachment and which of its values the variable carries, and sees what a
 * session reads; the password is never a value here, only a sealed row.
 */

/** An attachment as the select lists it: the service and version, and a dim note when per session. */
const attachmentOption = (attachment: AttachmentView): SelectOption => ({
  value: String(attachment.id),
  label: `${attachment.label} ${attachment.version}`,
  ...(attachment.scope === 'session' ? { note: 'per session' } : {}),
});

export interface FromService {
  /** The project's attachments. */
  readonly attachments: ReadonlyArray<AttachmentView>;
  /** The one picked, or the first; null when the project attaches nothing. */
  readonly attachment: AttachmentView | null;
  /** The value kinds a variable can carry on it. */
  readonly kinds: ReadonlyArray<EnvValueKind>;
  readonly carries: EnvValueKind;
  /** The database a database or URL variable names; null for the other kinds. */
  readonly database: string | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  /** What a session reads for the pick, with the password masked; null for the password itself. */
  readonly preview: string | null;
  readonly setAttachmentId: (id: number) => void;
  readonly setKind: (kind: EnvValueKind) => void;
  readonly setDatabase: (name: string) => void;
  readonly pending: boolean;
  readonly error: ApiError | null;
  /** Adds the variable to the attachment; `label` is the friendly name the lists show it under. */
  readonly add: (input: { envName: string; label: string }, onSuccess: () => void) => void;
}

/** The database the pick names: the one chosen when the attachment has it, else its first. */
const databaseOf = (
  attachment: AttachmentView | null,
  carries: EnvValueKind,
  pick: string | null,
): string | null => {
  if (attachment === null || !takesDatabase(carries)) {
    return null;
  }
  return pick !== null && attachment.databases.includes(pick)
    ? pick
    : (attachment.databases[0] ?? null);
};

/** The pick the owner made among the project's attachments, kinds and databases, with what follows. */
export const useFromService = (projectId: number | null): FromService => {
  const all = useAllAttachments();
  const edit = useEditAttachment();
  const [attachmentId, setAttachmentId] = useState<number | null>(null);
  const [kind, setKind] = useState<EnvValueKind | null>(null);
  const [databasePick, setDatabasePick] = useState<string | null>(null);
  const attachments = (all.data ?? []).filter((held) => held.projectId === projectId);
  const attachment = attachments.find((held) => held.id === attachmentId) ?? attachments[0] ?? null;
  const kinds = attachment === null ? [] : addableKinds(attachment);
  const fallbackKind = kinds.includes('url') ? 'url' : (kinds[0] ?? 'url');
  const carries = kind !== null && kinds.includes(kind) ? kind : fallbackKind;
  const database = databaseOf(attachment, carries, databasePick);
  return {
    attachments,
    attachment,
    kinds,
    carries,
    database,
    loading: all.data === undefined && !all.isError,
    loadError: all.isError && all.data === undefined ? all.error.message : null,
    preview: attachment === null ? null : previewFor(attachment, carries, database),
    setAttachmentId: (id: number): void => {
      edit.reset();
      setAttachmentId(id);
    },
    setKind: (next: EnvValueKind): void => {
      edit.reset();
      setKind(next);
    },
    setDatabase: setDatabasePick,
    pending: edit.isPending,
    error: edit.error,
    add: (input: { envName: string; label: string }, onSuccess: () => void): void => {
      if (attachment !== null && !edit.isPending) {
        edit.mutate(
          {
            id: attachment.id,
            patch: {
              add: [
                {
                  envName: input.envName,
                  carries,
                  ...(database === null ? {} : { database }),
                  label: input.label,
                },
              ],
            },
          },
          { onSuccess },
        );
      }
    },
  };
};

/** The line under what a session reads: when it is looked up, what the suffix and the seal mean. */
const readsHint = (from: FromService): string => {
  const suffix = from.attachment?.scope === 'session' && takesDatabase(from.carries);
  const sealed = from.carries === 'url' || isPassword(from.carries);
  const first = 'Looked up each time a session starts.';
  const closing = 'No expiry: the service owns the value.';
  if (suffix && sealed) {
    return `${first} The database name ends with the session, because the attachment is per session; the password inside it stays sealed and masked. ${closing}`;
  }
  if (suffix) {
    return `${first} The database name ends with the session, because the attachment is per session. ${closing}`;
  }
  if (sealed) {
    return `${first} The password${from.carries === 'url' ? ' inside it' : ''} stays sealed and masked. ${closing}`;
  }
  return `${first} ${closing}`;
};

/** What a session reads for the chosen value: the text, or the sealed password's row. */
const Reads = ({ from }: { readonly from: FromService }): ReactElement => (
  <Field label="In a session it reads">
    {(id) => (
      <>
        <output
          id={id}
          className={cx(
            fieldSurface,
            'block min-h-[40px] px-3 py-[9px] font-mono text-ui leading-normal [overflow-wrap:anywhere] text-prose',
          )}
        >
          {isPassword(from.carries) ? (
            <span className="flex items-center gap-2 font-sans">
              <Icon name="lock" size={12} className="text-dim" />
              Made by the hub
              <Badge tone="strong" size="sm">
                Sealed
              </Badge>
            </span>
          ) : (
            (from.preview ?? '')
          )}
        </output>
        <Hint>{readsHint(from)}</Hint>
      </>
    )}
  </Field>
);

/** The attachment, which value, which database, and what a session reads. */
export const FromServiceFields = ({
  from,
  projectId,
  projectName,
}: {
  readonly from: FromService;
  readonly projectId: number | null;
  readonly projectName: string;
}): ReactElement => {
  const { attachment } = from;
  if (from.loadError !== null) {
    return <Hint>The services could not be loaded: {from.loadError}</Hint>;
  }
  if (attachment === null) {
    return (
      <Hint>
        {from.loading ? 'Loading the services…' : `${projectName} has no service attached. `}
        {from.loading || projectId === null ? null : (
          <>
            Attach one on its{' '}
            <Link
              to={`/projects/${projectId}/credentials`}
              className="text-acc no-underline hover:text-acc-2"
            >
              Credentials tab
            </Link>
            , then follow it here.
          </>
        )}
      </Hint>
    );
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        <Field label="Attachment">
          {(id) => (
            <>
              <Select
                id={id}
                options={from.attachments.map(attachmentOption)}
                value={String(attachment.id)}
                onValueChange={(next) => from.setAttachmentId(Number(next))}
              />
              <Hint>{projectName}’s attachments. Attach more on the Credentials tab.</Hint>
            </>
          )}
        </Field>
        <Field label="Which value">
          {(id) => (
            <>
              <Select
                id={id}
                options={from.kinds.map((kind) => ({ value: kind, label: carriesLabel[kind] }))}
                value={from.carries}
                onValueChange={(next) =>
                  from.setKind(from.kinds.find((kind) => kind === next) ?? from.carries)
                }
              />
              <Hint>Host, port, user, password, database, URL, admin user or admin password.</Hint>
            </>
          )}
        </Field>
      </div>
      {from.database !== null && attachment.databases.length > 1 ? (
        <Field label="Of database">
          {(id) => (
            <Select
              id={id}
              options={attachment.databases.map((name) => ({ value: name, label: name }))}
              value={from.database ?? undefined}
              onValueChange={from.setDatabase}
            />
          )}
        </Field>
      ) : null}
      <Reads from={from} />
    </>
  );
};
