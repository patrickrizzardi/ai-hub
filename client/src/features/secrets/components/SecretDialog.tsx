import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextInput } from '@/components/ui/TextInput';
import type { SecretView } from '@shared/validation/Secret';

import type { Project } from '../../library/api/types';
import { RefusalNotice } from '../../services/components/RefusalNotice';
import type { ServicesRefusal } from '../../services/logic/refusals';
import { isWholeRefusal, readRefusal } from '../../services/logic/refusals';
import { useCreateSecret, useDeleteSecret, useUpdateSecret } from '../api/queries';
import { envNameFrom, envNameProblem } from '../logic/envName';
import { dayMonth, expiryDay, expiryInputValue, expiryIso } from '../logic/format';
import { FromServiceFields, useFromService } from './FromServiceFields';
import {
  ExpiryField,
  FieldError,
  footAlert,
  footMessage,
  Hint,
  issueFor,
  joinNotices,
  KindField,
  ReadableNotice,
  useDeleteFlow,
  ValueField,
} from './dialogParts';

/*
 * The dialogs for one project secret: add one, edit one (rename, change its expiry, replace its
 * value, delete it), or only replace its value. Each mounts while it is open, so a value typed
 * into it is forgotten when it closes; after a save the answer is the secret's view, which never
 * holds the value.
 */

const projectName = (projects: ReadonlyArray<Project>, id: number | null): string =>
  projects.find((project) => project.id === id)?.name ?? 'this project';

/** The service variant's refusal for the foot: one that names no field the dialog shows. */
/** The add button's word: a typed value is a secret, one from a service a variable. */
const saveWord = (source: 'typed' | 'service', pending: boolean): string => {
  if (source === 'service') {
    return pending ? 'Adding…' : 'Add variable';
  }
  return pending ? 'Saving…' : 'Save secret';
};

const serviceNotice = (refusal: ServicesRefusal | null): ReactElement | undefined =>
  refusal !== null && isWholeRefusal(refusal, (path) => path === 'add.0.envName') ? (
    <RefusalNotice refusal={refusal} />
  ) : undefined;

interface AddProps {
  readonly projects: ReadonlyArray<Project>;
  /** The project the dialog opened from, filled in; null lets the owner pick. */
  readonly projectId: number | null;
  readonly secrets: ReadonlyArray<SecretView>;
  readonly onClose: () => void;
  /** Swaps this dialog for the import, in the same project. */
  readonly onImport: (projectId: number | null) => void;
}

/** "Add a project secret": project, friendly name, variable made from the name, value, expiry. */
export const AddSecretDialog = ({
  projects,
  projectId: preset,
  secrets,
  onClose,
  onImport,
}: AddProps): ReactElement => {
  const create = useCreateSecret();
  const [projectId, setProjectId] = useState<number | null>(preset ?? projects[0]?.id ?? null);
  const [source, setSource] = useState<'typed' | 'service'>('typed');
  const fromService = useFromService(projectId);
  const [name, setName] = useState('');
  // the variable follows the name until the owner edits it
  const [envEdited, setEnvEdited] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [expiry, setExpiry] = useState('');
  const [plain, setPlain] = useState(false);
  const envName = envEdited ?? envNameFrom(name);
  const where = projectName(projects, projectId);
  const taken = secrets.some(
    (secret) =>
      secret.kind === 'project' && secret.projectId === projectId && secret.envName === envName,
  );
  const envProblem =
    envName === ''
      ? null
      : (envNameProblem(envName) ??
        (taken ? `${where} already has ${envName}. Replace it from its row instead.` : null));
  const ready =
    projectId !== null &&
    name.trim() !== '' &&
    envName !== '' &&
    envProblem === null &&
    (source === 'typed' ? value.trim() !== '' : fromService.attachment !== null);
  const { error } = create;
  const pending = create.isPending || fromService.pending;
  const serviceRefusal = readRefusal(fromService.error);
  const save = (): void => {
    if (!ready || pending) {
      return;
    }
    if (source === 'service') {
      fromService.add({ envName, label: name.trim() }, onClose);
      return;
    }
    create.mutate(
      {
        kind: 'project',
        projectId,
        envName,
        name: name.trim(),
        value,
        expiresAt: expiryIso(expiry),
        plain,
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Add a project secret"
      description="It becomes an environment variable in every session of the project you pick."
      busy={pending}
      focusFirstField
      footer={
        <>
          <Button
            variant="ghost"
            // on a phone it takes a row of its own, so Cancel and Save share the next
            className="mr-auto max-sm:basis-full max-sm:justify-start"
            disabled={pending}
            onClick={() => onImport(projectId)}
          >
            <Icon name="upload" size={14} />
            Import a .env instead
          </Button>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} aria-disabled={pending} onClick={save}>
            {saveWord(source, pending)}
          </Button>
        </>
      }
      notice={
        source === 'typed'
          ? footAlert(footMessage(error, ['name', 'envName', 'value', 'expiresAt']))
          : serviceNotice(serviceRefusal)
      }
    >
      <Field label="Project">
        {(id) => (
          <>
            <Select
              id={id}
              options={projects.map((project) => ({
                value: String(project.id),
                label: project.name,
              }))}
              value={projectId === null ? undefined : String(projectId)}
              onValueChange={(next) => setProjectId(Number(next))}
              placeholder="Pick a project"
            />
            {preset === null ? null : (
              <Hint>Filled in because you opened this from {projectName(projects, preset)}.</Hint>
            )}
          </>
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        <Field label="Friendly name">
          {(id) => (
            <>
              <TextInput id={id} value={name} onChange={(event) => setName(event.target.value)} />
              <FieldError message={issueFor(error, 'name')} />
              <Hint>What lists and the change log call it.</Hint>
            </>
          )}
        </Field>
        <Field label="Environment variable">
          {(id) => (
            <>
              <TextInput
                id={id}
                value={envName}
                onChange={(event) => setEnvEdited(event.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="font-mono text-ui"
                aria-invalid={envProblem === null ? undefined : true}
              />
              <FieldError
                message={
                  envProblem ??
                  (source === 'typed'
                    ? issueFor(error, 'envName')
                    : (serviceRefusal?.fields.get('add.0.envName') ?? null))
                }
              />
              {envProblem === null ? (
                <span className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
                  {envName === '' ? null : (
                    <Icon name="check" size={12} className="mt-[3px] flex-none text-ok" />
                  )}
                  <span>
                    {envEdited === null ? 'Made from the name. ' : ''}Capital letters, digits and
                    underscores{envName === '' ? '.' : `; free in ${where}.`}
                  </span>
                </span>
              ) : null}
            </>
          )}
        </Field>
      </div>
      <Field label="Value from" group>
        {() => (
          <>
            <SegmentedControl
              aria-label="Value from"
              framed
              segments={[
                { value: 'typed', label: 'Typed value' },
                { value: 'service', label: 'From a service' },
              ]}
              wide
              value={source}
              onValueChange={setSource}
            />
            <Hint>
              Typed is a value you paste. From a service follows an attachment, so it stays right
              after a wipe or a restart.
            </Hint>
          </>
        )}
      </Field>
      {source === 'typed' ? (
        <>
          <ValueField
            label="Value"
            value={value}
            onChange={setValue}
            error={issueFor(error, 'value')}
            hint={
              plain
                ? 'Several lines are fine. Once saved it is sealed at rest and shown on this page.'
                : 'Several lines are fine, for an SSH key or a certificate. Once saved it is sealed: it can be replaced, never shown again.'
            }
          />
          <KindField plain={plain} onChange={setPlain} />
          <ExpiryField value={expiry} onChange={setExpiry} error={issueFor(error, 'expiresAt')} />
          <ReadableNotice project={where} plain={plain} />
        </>
      ) : (
        <>
          <FromServiceFields from={fromService} projectId={projectId} projectName={where} />
          <ReadableNotice project={where}>
            {fromService.attachment === null
              ? 'Use dev and test values only.'
              : `It reaches ${where}’s own ${fromService.attachment.label} ${fromService.attachment.version}, so use it for dev and test data only.`}
          </ReadableNotice>
        </>
      )}
    </Dialog>
  );
};

interface EditProps {
  readonly secret: SecretView;
  readonly projects: ReadonlyArray<Project>;
  readonly onClose: () => void;
}

const savedLine = (secret: SecretView, projects: ReadonlyArray<Project>): string =>
  `${projectName(projects, secret.projectId)} · ${secret.name} · saved ${dayMonth(secret.updatedAt)}`;

/**
 * Edit a project secret: rename it, change or clear its expiry, replace its value (left empty, the
 * value stays), or delete it from the foot. Save sends only what changed.
 */
export const EditSecretDialog = ({ secret, projects, onClose }: EditProps): ReactElement => {
  const update = useUpdateSecret();
  const remove = useDeleteSecret();
  const [name, setName] = useState(secret.name);
  const [value, setValue] = useState('');
  const [expiry, setExpiry] = useState(expiryInputValue(secret.expiresAt));
  const [plain, setPlain] = useState(secret.plain);
  const envName = secret.envName ?? secret.name;
  const patch = {
    ...(plain === secret.plain ? {} : { plain }),
    ...(name.trim() === secret.name ? {} : { name: name.trim() }),
    ...(value === '' ? {} : { value }),
    ...(expiry === expiryInputValue(secret.expiresAt) ? {} : { expiresAt: expiryIso(expiry) }),
  };
  const changed = Object.keys(patch).length > 0 && name.trim() !== '';
  const deletion = useDeleteFlow({
    thing: envName,
    pending: remove.isPending,
    locked: update.isPending,
    error: remove.error,
    onDelete: () => remove.mutate(secret.id, { onSuccess: onClose }),
  });
  const { error } = update;
  const save = (): void => {
    if (!update.isPending && !remove.isPending) {
      update.mutate({ id: secret.id, ...patch }, { onSuccess: onClose });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={envName}
      description={savedLine(secret, projects)}
      busy={update.isPending || remove.isPending}
      footer={
        <>
          {deletion.button}
          <Button variant="ghost" disabled={update.isPending || remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!changed}
            aria-disabled={update.isPending || remove.isPending}
            onClick={save}
          >
            {update.isPending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
      notice={joinNotices(
        deletion.notice,
        footAlert(footMessage(error, ['name', 'value', 'expiresAt'])),
        footAlert(footMessage(remove.error)),
      )}
    >
      <Field label="Friendly name">
        {(id) => (
          <>
            <TextInput id={id} value={name} onChange={(event) => setName(event.target.value)} />
            <FieldError message={issueFor(error, 'name')} />
          </>
        )}
      </Field>
      <ValueField
        label="New value"
        optional
        value={value}
        onChange={setValue}
        error={issueFor(error, 'value')}
        hint="Left empty, the saved value stays. A new one replaces it, and the old one is gone once you save."
      />
      <KindField plain={plain} onChange={setPlain} saved={secret.plain} />
      <ExpiryField value={expiry} onChange={setExpiry} error={issueFor(error, 'expiresAt')} />
    </Dialog>
  );
};

/** Only a new value for a secret, as its row's Replace opens it. */
export const ReplaceSecretDialog = ({ secret, projects, onClose }: EditProps): ReactElement => {
  const update = useUpdateSecret();
  const [value, setValue] = useState('');
  // empty keeps the expiry as it is: a replaced value usually comes with a new date
  const [expiry, setExpiry] = useState('');
  const envName = secret.envName ?? secret.name;
  const expiryHint =
    secret.expiresAt === null
      ? 'Empty leaves it with no expiry.'
      : `Empty keeps the current expiry, ${expiryDay(secret.expiresAt)}. To clear it, use Edit.`;
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={`Replace ${envName}`}
      description={savedLine(secret, projects)}
      busy={update.isPending}
      footer={
        <>
          <Button variant="ghost" disabled={update.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={value.trim() === ''}
            aria-disabled={update.isPending}
            onClick={() => {
              if (!update.isPending) {
                update.mutate(
                  {
                    id: secret.id,
                    value,
                    ...(expiry === '' ? {} : { expiresAt: expiryIso(expiry) }),
                  },
                  { onSuccess: onClose },
                );
              }
            }}
          >
            {update.isPending ? 'Replacing…' : 'Replace value'}
          </Button>
        </>
      }
      notice={footAlert(footMessage(update.error, ['value', 'expiresAt']))}
    >
      <ValueField
        label="New value"
        value={value}
        onChange={setValue}
        error={issueFor(update.error, 'value')}
        hint="The old value is gone once you save."
      />
      <ExpiryField
        label="New expiry"
        hint={expiryHint}
        value={expiry}
        onChange={setExpiry}
        error={issueFor(update.error, 'expiresAt')}
      />
    </Dialog>
  );
};
