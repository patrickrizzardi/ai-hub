import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import type {
  AttachInput,
  AttachmentScope,
  AttachPreview,
  EnvValueKind,
} from '@shared/validation/ServiceAttachment';
import type { ServiceSettingsView } from '@shared/validation/Services';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { FieldTable } from '@/components/ui/FieldTable';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';

import { FieldError, Hint } from '../../secrets/components/dialogParts';
import { listNames } from '../../secrets/logic/format';
import { useAttach, useAttachPreview } from '../api/attachments';
import { useServicesView } from '../api/queries';
import { isWholeRefusal, previewRefusal, readRefusal } from '../logic/refusals';
import type { ServicesRefusal } from '../logic/refusals';
import { carriesLabel } from '../logic/variables';

/*
 * "Attach a service to <project>" (docs/mockups/services/AttachDialog, AttachErrors, AttachPhone):
 * the service and version, the databases (the hub's default first, a slug of the project's name),
 * the scope, and the variables with their names to change and what each reads in a session. Every
 * change asks the hub for a preview, which names each refusal at its field before Attach; the
 * attach's own refusal lands at its field the same way, or in the foot with its next step. The
 * password row has no value: the hub makes it and seals it, and nothing here can ask for one.
 */

const scopeSegments = (
  projectName: string,
): Array<{ value: AttachmentScope; label: ReactElement }> => [
  {
    value: 'project',
    label: (
      <>
        <span className="text-row leading-[1.3] font-medium">For the project</span>
        <span className="text-small leading-[1.4] text-dim">
          One set of databases that every {projectName} session shares.
        </span>
      </>
    ),
  },
  {
    value: 'session',
    label: (
      <>
        <span className="text-row leading-[1.3] font-medium">Per session</span>
        <span className="text-small leading-[1.4] text-dim">
          Each session gets its own copy, named with the session and dropped when it ends, so
          parallel agents don’t collide.
        </span>
      </>
    ),
  },
];

/** What the line under the service choice says about where the project's data lives. */
const isolationLine = (preview: AttachPreview, projectName: string): string =>
  preview.isolation === 'shared-instance'
    ? `${preview.label} is shared: ${projectName} gets its own user on the ${preview.label} ${preview.version} instance${
        preview.sharedWith.length === 0
          ? ''
          : `, which ${listNames(preview.sharedWith)} ${preview.sharedWith.length === 1 ? 'also uses' : 'also use'}`
      }. Neither can see the other’s databases.`
    : `${projectName} gets a ${preview.label} ${preview.version} instance of its own: nothing else runs on it.`;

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

/** The variables: what each carries, its name to change, and what it reads in a session. */
export const VariablesTable = ({
  rows,
  names,
  onRename,
  errorFor,
}: {
  readonly rows: ReadonlyArray<{ readonly carries: EnvValueKind; readonly preview: string | null }>;
  readonly names: Readonly<Partial<Record<EnvValueKind, string>>>;
  readonly onRename: (carries: EnvValueKind, name: string) => void;
  readonly errorFor: (carries: EnvValueKind) => string | null;
}): ReactElement => (
  <FieldTable aria-label="Environment variables">
    <div role="row" className={`grid bg-surface max-[760px]:hidden ${tableColumns}`}>
      {['Carries', 'Variable', 'Value in a session'].map((name) => (
        <span key={name} role="columnheader" className="px-3 py-2 text-small font-medium text-dim">
          {name}
        </span>
      ))}
    </div>
    {rows.map(({ carries, preview }) => {
      const error = errorFor(carries);
      return (
        <div
          key={carries}
          role="row"
          className={`grid items-start border-t border-line-solid bg-panel first:border-t-0 ${tableColumns}`}
        >
          <span
            role="rowheader"
            className="px-3 pt-[15px] pb-2 text-ui leading-normal text-dim max-[760px]:pt-2.5 max-[760px]:pb-0"
          >
            {carriesLabel[carries]}
          </span>
          <span role="cell" className="grid gap-1.5 px-2 py-2 max-[760px]:px-3">
            <TextInput
              aria-label={`${carriesLabel[carries]} variable`}
              value={names[carries] ?? ''}
              onChange={(event) => onRename(carries, event.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-label"
              aria-invalid={error === null ? undefined : true}
            />
            <FieldError message={error} />
          </span>
          <span role="cell" className="px-3 pt-[13px] pb-2 max-[760px]:pt-0 max-[760px]:pb-3">
            <SessionValue carries={carries} preview={preview} />
          </span>
        </div>
      );
    })}
  </FieldTable>
);

/** The databases: one input each, remove beside each but the last one left, and Add a database. */
const DatabasesField = ({
  names,
  onChange,
  errorAt,
  scratchOf,
}: {
  readonly names: ReadonlyArray<string>;
  readonly onChange: (names: Array<string>) => void;
  readonly errorAt: (index: number) => string | null;
  readonly scratchOf: string;
}): ReactElement => (
  <Field label="Databases">
    {() => (
      <>
        <div className="grid gap-2">
          {names.map((name, index) => {
            const error = errorAt(index);
            return (
              <div key={index} className="grid gap-1">
                <div className="flex items-center gap-2">
                  <TextInput
                    aria-label={`Database ${index + 1}`}
                    value={name}
                    onChange={(event) =>
                      onChange(names.map((held, at) => (at === index ? event.target.value : held)))
                    }
                    spellCheck={false}
                    autoComplete="off"
                    className="font-mono text-ui"
                    aria-invalid={error === null ? undefined : true}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label={`Remove database ${name === '' ? index + 1 : name}`}
                    disabled={names.length === 1}
                    onClick={() => onChange(names.filter((_held, at) => at !== index))}
                  >
                    <Icon name="close" size={12} />
                  </Button>
                </div>
                <FieldError message={error} />
              </div>
            );
          })}
        </div>
        {names.length < 8 ? (
          <button
            type="button"
            onClick={() => onChange([...names, ''])}
            className="flex w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label font-medium text-acc hover:text-acc-2"
          >
            <Icon name="plus" size={12} />
            Add a database
          </button>
        ) : null}
        <Hint>
          Letters, digits and underscores; the first is the one the variables carry. The user can
          also make scratch databases named <code className="font-mono">{scratchOf}_*</code>, for
          test suites that make one per file.
        </Hint>
      </>
    )}
  </Field>
);

/** The refusal of the whole attach, in the foot, with its next step. */
const WholeRefusal = ({ refusal }: { readonly refusal: ServicesRefusal }): ReactElement => (
  <span role="alert" className="text-small leading-[1.4] text-crit">
    {refusal.message}
    {refusal.next === null ? null : <> {refusal.next}</>}
    {refusal.link === null ? null : (
      <>
        {' '}
        <Link to={refusal.link.to} className="text-acc no-underline hover:text-acc-2">
          {refusal.link.label}
        </Link>
        .
      </>
    )}
  </span>
);

const serviceSegments = (
  services: ReadonlyArray<ServiceSettingsView>,
): Array<{ value: string; label: string }> =>
  services.map((service) => ({ value: service.service, label: service.label }));

interface Draft {
  readonly service: string;
  readonly version: string | null;
  /** Null until the owner edits them: the hub's default (a slug of the project name) stands. */
  readonly databases: ReadonlyArray<string> | null;
  readonly scope: AttachmentScope;
  readonly env: Readonly<Partial<Record<EnvValueKind, string>>>;
}

const inputOf = (draft: Draft): AttachInput => ({
  service: draft.service,
  ...(draft.version === null ? {} : { version: draft.version }),
  ...(draft.databases === null ? {} : { databases: [...draft.databases] }),
  scope: draft.scope,
  env: draft.env,
});

const fresh = (service: ServiceSettingsView | undefined): Draft | null =>
  service === undefined
    ? null
    : { service: service.service, version: null, databases: null, scope: 'project', env: {} };

/** Whether the preview refuses anything: the whole attach, a database or a variable name. */
const previewRefuses = (preview: AttachPreview): boolean =>
  preview.refusal !== null ||
  preview.databases.some((database) => database.refusal !== null) ||
  preview.env.some((entry) => entry.refusal !== null);

// the paths the dialog's fields show a refusal at; any other refusal shows in the foot
const FIELD_PATH = /^(?:databases\.\d+|env\.[a-z]+)$/;

/** The foot's refusal: the attach's own when it names no field, else the preview's whole one. */
const FootNotice = ({
  refusal,
  preview,
}: {
  readonly refusal: ServicesRefusal | null;
  readonly preview: AttachPreview | undefined;
}): ReactElement | null => {
  if (refusal !== null && isWholeRefusal(refusal, (path) => FIELD_PATH.test(path))) {
    return <WholeRefusal refusal={refusal} />;
  }
  const whole = preview?.refusal ?? null;
  return whole === null ? null : <WholeRefusal refusal={previewRefusal(whole)} />;
};

/** What the dialog shows before a service can be picked: loading, a failed read, or none on. */
const NoServices = ({
  loading,
  error,
}: {
  readonly loading: boolean;
  readonly error: string | null;
}): ReactElement => {
  if (error !== null) {
    return <Hint>The services could not be loaded: {error}</Hint>;
  }
  if (loading) {
    return <Hint>Loading the services…</Hint>;
  }
  return (
    <Hint>
      No service is switched on. Switch one on in{' '}
      <Link to="/settings/services" className="text-acc no-underline hover:text-acc-2">
        Settings › Services
      </Link>
      .
    </Hint>
  );
};

interface BodyProps {
  readonly projectName: string;
  readonly enabled: ReadonlyArray<ServiceSettingsView>;
  readonly setting: ServiceSettingsView;
  readonly draft: Draft;
  readonly preview: AttachPreview | undefined;
  /** The preview is on its way: its per-name refusals may be about the names before the edit. */
  readonly checking: boolean;
  readonly databases: ReadonlyArray<string>;
  readonly refusal: ServicesRefusal | null;
  readonly update: (change: Partial<Draft>) => void;
}

const AttachBody = ({
  projectName,
  enabled,
  setting,
  draft,
  preview,
  checking,
  databases,
  refusal,
  update,
}: BodyProps): ReactElement => {
  const fieldRefusal = (path: string): string | null => refusal?.fields.get(path) ?? null;
  const previewAt = (index: number): string | null =>
    draft.databases === null || checking
      ? null
      : (preview?.databases[index]?.refusal?.message ?? null);
  return (
    <>
      <Field label="Service">
        {() => (
          <>
            <SegmentedControl
              aria-label="Service"
              framed
              segments={serviceSegments(enabled)}
              value={draft.service}
              onValueChange={(service) =>
                update({ service, version: null, databases: null, env: {} })
              }
              className="w-fit max-sm:w-full"
            />
            {preview === undefined ? null : <Hint>{isolationLine(preview, projectName)}</Hint>}
          </>
        )}
      </Field>
      <Field label="Version">
        {(id) => (
          <>
            <Select
              id={id}
              options={setting.allowedVersions.value.map((version, index) => ({
                value: version,
                label: index === 0 ? `${version} · default` : version,
              }))}
              value={draft.version ?? setting.allowedVersions.value[0]}
              onValueChange={(version) => update({ version })}
            />
            <Hint>The versions allowed in Settings › Services. The default is the newest.</Hint>
          </>
        )}
      </Field>
      {preview?.env.some(({ carries }) => carries === 'database') === true ? (
        <DatabasesField
          names={databases}
          onChange={(names) => update({ databases: names })}
          scratchOf={databases[0] ?? ''}
          errorAt={(index) => fieldRefusal(`databases.${index}`) ?? previewAt(index)}
        />
      ) : null}
      <Field label="Scope">
        {() => (
          <SegmentedControl
            aria-label="Scope"
            look="cards"
            segments={scopeSegments(projectName)}
            value={draft.scope}
            onValueChange={(scope) => update({ scope })}
          />
        )}
      </Field>
      <div className="grid gap-[7px]">
        <span className="text-label leading-none font-medium text-dim">Environment variables</span>
        {preview === undefined ? (
          <Hint>Reading what the hub would make…</Hint>
        ) : (
          <VariablesTable
            rows={preview.env}
            names={Object.fromEntries(
              preview.env.map(({ carries, envName }) => [carries, draft.env[carries] ?? envName]),
            )}
            onRename={(carries, name) => update({ env: { ...draft.env, [carries]: name } })}
            errorFor={(carries) =>
              fieldRefusal(`env.${carries}`) ??
              preview.env.find((entry) => entry.carries === carries)?.refusal?.message ??
              null
            }
          />
        )}
        <Hint>
          The names are yours to change; the values come from the service when a session starts, and
          the host and port are the ones inside the sandbox. The password is generated and sealed:
          nobody sees it, and it is masked in transcripts and logs.
        </Hint>
        {(preview?.notes ?? []).map((note) => (
          <Hint key={note}>{note}</Hint>
        ))}
      </div>
    </>
  );
};

/** Attach a service to the project. */
export const AttachDialog = ({
  projectId,
  projectName,
  onClose,
}: {
  readonly projectId: number;
  readonly projectName: string;
  readonly onClose: () => void;
}): ReactElement => {
  const view = useServicesView();
  const enabled = (view.data?.services ?? []).filter((service) => service.enabled.value);
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = draft ?? fresh(enabled[0]);
  const preview = useAttachPreview(projectId, current === null ? null : inputOf(current));
  const attach = useAttach(projectId);
  const setting = enabled.find((service) => service.service === current?.service);
  const shown = preview.data;
  const refusal = readRefusal(attach.error);
  const update = (change: Partial<Draft>): void => {
    if (current !== null) {
      attach.reset();
      setDraft({ ...current, ...change });
    }
  };
  const databases = current?.databases ?? shown?.databases.map(({ name }) => name) ?? [];
  const hasDatabases = shown?.env.some(({ carries }) => carries === 'database') === true;
  const ready =
    current !== null &&
    shown !== undefined &&
    !previewRefuses(shown) &&
    !preview.isFetching &&
    databases.every((name) => name !== '');
  const save = (): void => {
    if (current !== null && ready && !attach.isPending) {
      attach.mutate(inputOf({ ...current, databases: hasDatabases ? databases : null }), {
        onSuccess: onClose,
      });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={`Attach a service to ${projectName}`}
      description="The hub makes the user and the databases, and hands the agents the connection details."
      busy={attach.isPending}
      footer={
        <>
          <Button variant="ghost" disabled={attach.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} aria-disabled={attach.isPending} onClick={save}>
            {attach.isPending
              ? 'Attaching…'
              : `Attach${shown === undefined ? '' : ` ${shown.label} ${shown.version}`}`}
          </Button>
        </>
      }
      notice={<FootNotice refusal={refusal} preview={shown} />}
    >
      {current === null || setting === undefined ? (
        <NoServices
          loading={view.data === undefined}
          error={view.isError ? view.error.message : null}
        />
      ) : (
        <AttachBody
          projectName={projectName}
          enabled={enabled}
          setting={setting}
          draft={current}
          preview={shown}
          checking={preview.isFetching}
          databases={databases}
          refusal={refusal}
          update={update}
        />
      )}
    </Dialog>
  );
};
