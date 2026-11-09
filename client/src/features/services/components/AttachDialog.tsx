import type { ReactElement } from 'react';
import { useId, useRef } from 'react';
import { Link } from 'react-router';

import type { AttachPreview } from '@shared/validation/ServiceAttachment';
import type { ServiceInstanceView, ServiceSettingsView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { changeThenFocus, namedIn } from '@/lib/focus';

import { Banner } from '../../inbox/components/DetailParts';
import { FieldError, Hint } from '../../secrets/components/dialogParts';
import { listNames } from '../../secrets/logic/format';
import { useAttach } from '../api/attachments';
import { useServiceInstances, useServicesView } from '../api/queries';
import { TESTING_ONLY } from '../logic/catalogText';
import { atField, isWholeRefusal, previewRefusal, readRefusal } from '../logic/refusals';
import type { ServicesRefusal } from '../logic/refusals';
import { carriesLabel } from '../logic/variables';
import type { Draft, Suggested } from './attachDraft';
import { inputOf, useAttachDraft } from './attachDraft';
import { RefusalNotice } from './RefusalNotice';
import { fixedOnceAttached, scopeSegments } from './scopeCards';
import { passwordLine, VariablesTable } from './VariablesTable';

/*
 * "Attach a service to <project>" (docs/mockups/services/AttachDialog, AttachErrors, AttachPhone):
 * the service and version, the databases (the hub's default first, a slug of the project's name),
 * the scope, and the variables with their names to change and what each reads in a session. Every
 * change asks the hub for a preview, which names each refusal at its field before Attach; the
 * attach's own refusal lands at its field the same way, or in the foot with its next step. The
 * password row has no value: the hub makes it and seals it, and nothing here can ask for one. An
 * attach can wait a minute or more for its instance's first start; the dialog can be closed while
 * it does, and the hub carries on.
 */

const MAX_DATABASES = 8;

/** What the line under the service choice says about where the project's data lives. */
const isolationLine = (preview: AttachPreview, projectName: string): string =>
  preview.isolation === 'shared-instance'
    ? `${preview.label} is shared: ${projectName} gets its own user on the ${preview.label} ${preview.version} instance${
        preview.sharedWith.length === 0
          ? ''
          : `, which ${listNames(preview.sharedWith)} ${preview.sharedWith.length === 1 ? 'also uses' : 'also use'}`
      }. Neither can see the other’s databases.`
    : `${projectName} gets a ${preview.label} ${preview.version} instance of its own: nothing else runs on it.`;

const linkButton =
  'flex w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label font-medium text-acc hover:text-acc-2 max-sm:min-h-11';

/** The databases: one input each, remove beside each but the last one left, and Add a database. */
const DatabasesField = ({
  names,
  onChange,
  errorAt,
  scratchOf,
  skipped,
}: {
  readonly names: ReadonlyArray<string>;
  readonly onChange: (names: Array<string>) => void;
  readonly errorAt: (index: number) => string | null;
  readonly scratchOf: string;
  /** The shared server was not asked what it holds (it is stopped): say a refusal may come later. */
  readonly skipped: string | null;
}): ReactElement => {
  const list = useRef<HTMLDivElement>(null);
  const errorBase = useId();
  const inputName = (index: number): string => `Database ${index + 1}`;
  return (
    <Field label="Databases" group>
      {() => (
        <>
          <div ref={list} className="grid gap-2">
            {names.map((name, index) => {
              const error = errorAt(index);
              const errorId = `${errorBase}-${index}`;
              return (
                <div key={index} className="grid gap-1">
                  <div className="flex items-center gap-2">
                    <TextInput
                      aria-label={inputName(index)}
                      value={name}
                      onChange={(event) =>
                        onChange(
                          names.map((held, at) => (at === index ? event.target.value : held)),
                        )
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
                      aria-label={`Remove database ${name === '' ? index + 1 : name}`}
                      disabled={names.length === 1}
                      className="max-sm:size-11"
                      onClick={() =>
                        changeThenFocus(
                          () => onChange(names.filter((_held, at) => at !== index)),
                          // the row that moved into this place, else the one above
                          () => namedIn(list.current, inputName(Math.min(index, names.length - 2))),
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
          {names.length < MAX_DATABASES ? (
            <button
              type="button"
              onClick={() =>
                changeThenFocus(
                  () => onChange([...names, '']),
                  () => namedIn(list.current, inputName(names.length)),
                )
              }
              className={linkButton}
            >
              <Icon name="plus" size={12} />
              Add a database
            </button>
          ) : null}
          <Hint>
            Lowercase letters, digits and underscores, starting with a letter; the first is the one
            the variables carry. The user can also make scratch databases named{' '}
            <code className="font-mono">{scratchOf === '' ? '<first database>' : scratchOf}_*</code>
            , for test suites that make one per file.
          </Hint>
          {skipped === null ? null : <Hint>{skipped}</Hint>}
        </>
      )}
    </Field>
  );
};

/** Every catalog service, the ones switched off shown but not choosable. */
const serviceSegments = (
  services: ReadonlyArray<ServiceSettingsView>,
): Array<{ value: string; label: string; disabled: boolean }> =>
  services.map((service) => ({
    value: service.service,
    label: service.label,
    disabled: !service.enabled.value,
  }));

/** Why a service is dimmed in the picker, and where to switch it on. */
const SwitchedOff = ({
  services,
}: {
  readonly services: ReadonlyArray<ServiceSettingsView>;
}): ReactElement | null => {
  const off = services.filter((service) => !service.enabled.value).map(({ label }) => label);
  return off.length === 0 ? null : (
    <Hint>
      {listNames(off)} {off.length === 1 ? 'is' : 'are'} turned off in{' '}
      <Link to="/settings/services" className="text-acc no-underline hover:text-acc-2">
        Settings › Services
      </Link>
      .
    </Hint>
  );
};

/** Whether the preview refuses anything: the whole attach, a database or a variable name. */
const previewRefuses = (preview: AttachPreview): boolean =>
  preview.refusal !== null ||
  preview.databases.some((database) => database.refusal !== null) ||
  preview.env.some((entry) => entry.refusal !== null);

// the paths the dialog's fields show a refusal at; any other refusal shows in the foot
const FIELD_PATH = /^(?:databases\.\d+|env\.[a-z]+)$/;

/**
 * The foot's refusal: the attach's own when it names no field, else the preview's whole one. A
 * failed start whose instance is still there points at that instance's row.
 */
const FootNotice = ({
  refusal,
  preview,
  instance,
}: {
  readonly refusal: ServicesRefusal | null;
  readonly preview: AttachPreview | undefined;
  readonly instance: ServiceInstanceView | undefined;
}): ReactElement | null => {
  if (refusal !== null && isWholeRefusal(refusal, (path) => FIELD_PATH.test(path))) {
    const link =
      refusal.link === null || refusal.code !== 'startFailed'
        ? refusal.link
        : { ...refusal.link, to: instanceHref(instance) };
    return <RefusalNotice refusal={{ ...refusal, link }} />;
  }
  const whole = preview?.refusal ?? null;
  return whole === null ? null : <RefusalNotice refusal={previewRefusal(whole)} />;
};

/** What the dialog shows before a service can be picked: loading, a failed read, or none on. */
export const NoServices = ({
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

/** The instance an attach goes to: the shared one of its version, or the project's own. */
const useAttachInstance = (
  preview: AttachPreview | undefined,
  projectId: number,
): ServiceInstanceView | undefined => {
  const instances = useServiceInstances();
  return preview === undefined
    ? undefined
    : instances.data?.find(
        (held) =>
          held.service === preview.service &&
          held.version === preview.version &&
          (preview.isolation === 'shared-instance'
            ? held.projectId === null
            : held.projectId === projectId),
      );
};

/** Settings › Services, at the instance's row when there is one. */
const instanceHref = (instance: ServiceInstanceView | undefined): string =>
  `/settings/services${instance === undefined ? '' : `#service-instance-${instance.id}`}`;

/**
 * While the attach waits: whether the instance is starting (for the first time when there is none
 * yet), and what closing the dialog leaves. A first start that fails removes the instance it made,
 * so its reason shows only here: that wait asks the owner to keep the dialog open.
 */
const WaitingLine = ({
  preview,
  instance,
}: {
  readonly preview: AttachPreview;
  readonly instance: ServiceInstanceView | undefined;
}): ReactElement => {
  const name = `${preview.label} ${preview.version}`;
  const running = instance?.state === 'running';
  if (instance === undefined) {
    return (
      <>
        Starting {name} for the first time. This can take a minute, longer if the image has to
        download. Keep this open to see the outcome: if the start fails, nothing is attached and the
        reason shows only here. Closing leaves the hub working, and the attachment shows in the list
        when it is made.
      </>
    );
  }
  return (
    <>
      {running
        ? `Making the user and the databases on ${name}.`
        : `Starting ${name}. This can take a minute, longer if the image has to download. Its row in `}
      {running ? null : (
        <>
          <Link to={instanceHref(instance)} className="text-acc no-underline hover:text-acc-2">
            Settings › Services
          </Link>{' '}
          shows how it is going.
        </>
      )}{' '}
      You can close this: the hub carries on, and the attachment shows in the list when it is made.
      If it fails after you close, nothing is attached; attach again to see why.
    </>
  );
};

interface BodyProps {
  readonly projectName: string;
  /** Every catalog service, switched on or off. */
  readonly services: ReadonlyArray<ServiceSettingsView>;
  readonly setting: ServiceSettingsView;
  readonly draft: Draft;
  readonly preview: AttachPreview | undefined;
  /** The preview is on its way: its per-name refusals may be about the names before the edit. */
  readonly checking: boolean;
  /** The preview could not be read: the fields stay, and the table's place says why. */
  readonly previewFailed: ServicesRefusal | null;
  readonly suggested: Suggested | null;
  /** Names under a prefix are about to replace names the project already has. */
  readonly suggesting: boolean;
  readonly databases: ReadonlyArray<string>;
  readonly refusal: ServicesRefusal | null;
  readonly update: (change: Partial<Draft>) => void;
}

/** The variables: the table from the preview, or why there is none yet. */
const VariablesPart = ({
  projectName,
  draft,
  preview,
  previewFailed,
  suggested,
  suggesting,
  fieldRefusal,
  update,
}: Pick<
  BodyProps,
  'projectName' | 'draft' | 'preview' | 'previewFailed' | 'suggested' | 'suggesting' | 'update'
> & {
  readonly fieldRefusal: (path: string) => string | null;
}): ReactElement => {
  // a refusal of the whole attach is the foot's; the same words under every name would be noise.
  // While the dialog fills names under a prefix the "already given" refusals are about to go, and a
  // refusal of a name no longer in its field is about the name before the edit: neither is shown.
  const perName = preview?.refusal === null && !suggesting;
  let table: ReactElement = <Hint>Reading what the hub would make…</Hint>;
  if (previewFailed !== null) {
    table = (
      <p role="alert" className="m-0 text-small leading-[1.4] text-crit">
        The hub could not say what it would make: {previewFailed.message} Change what it names, or
        close and try again.
      </p>
    );
  } else if (preview !== undefined) {
    table = (
      <VariablesTable
        rows={preview.env.map(({ carries, envName, preview: value, refusal: problem }) => ({
          key: carries,
          carries,
          name: draft.env[carries] ?? envName,
          inputLabel: `${carriesLabel[carries]} variable`,
          preview: value,
          error:
            fieldRefusal(`env.${carries}`) ??
            (perName && problem !== null && (draft.env[carries] ?? envName) === envName
              ? atField(problem.code, problem.message)
              : null),
          onRename: (name: string): void => {
            update({ env: { ...draft.env, [carries]: name } });
          },
        }))}
      />
    );
  }
  return (
    <div className="grid gap-[7px]">
      <span className="text-label leading-none font-medium text-dim">Environment variables</span>
      {table}
      {/* always here, so the one line that says the names were rewritten is read when it appears;
          empty, it takes back the grid's gap */}
      <p role="status" className="m-0 empty:-mt-[7px]">
        {suggested === null ? null : (
          <Hint>
            The default names are already used in {projectName}, so these start with{' '}
            <code className="font-mono">{suggested.prefix}</code>. They are yours to change.
          </Hint>
        )}
      </p>
      <Hint>
        The names are yours to change; the values come from the service when a session starts, and
        the host and port are the ones inside the sandbox. {passwordLine}
      </Hint>
      {(preview?.notes ?? []).map((note) => (
        <Hint key={note}>{note}</Hint>
      ))}
    </div>
  );
};

const AttachBody = ({
  projectName,
  services,
  setting,
  draft,
  preview,
  checking,
  previewFailed,
  suggested,
  suggesting,
  databases,
  refusal,
  update,
}: BodyProps): ReactElement => {
  const fieldRefusal = (path: string): string | null =>
    refusal?.fields.get(path) ?? previewFailed?.fields.get(path) ?? null;
  const previewAt = (index: number): string | null => {
    const problem = preview?.databases[index]?.refusal ?? null;
    return draft.databases === null || checking || preview?.refusal !== null || problem === null
      ? null
      : atField(problem.code, problem.message);
  };
  // a service with no databases (Dragonfly) has none to name and no scope to choose
  const hasDatabases =
    preview === undefined || preview.env.some(({ carries }) => carries === 'database');
  const skipped =
    preview?.leftoverCheck === 'skipped'
      ? `${preview.label} ${preview.version} isn’t running, so these names were not checked against the databases it already holds. If one is a leftover, the attach says so once it has started.`
      : null;
  return (
    <>
      <Field label="Service" group>
        {() => (
          <>
            <SegmentedControl
              aria-label="Service"
              framed
              wide
              segments={serviceSegments(services)}
              value={draft.service}
              onValueChange={(service) =>
                update({ service, version: null, databases: null, env: {} })
              }
            />
            {preview === undefined ? null : <Hint>{isolationLine(preview, projectName)}</Hint>}
            <SwitchedOff services={services} />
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
                label: version,
                ...(index === 0 ? { note: 'default' } : {}),
              }))}
              value={draft.version ?? setting.allowedVersions.value[0]}
              onValueChange={(version) => update({ version })}
            />
            <Hint>The versions allowed in Settings › Services. The default is the newest.</Hint>
          </>
        )}
      </Field>
      {hasDatabases ? (
        <DatabasesField
          names={databases}
          onChange={(names) => update({ databases: names })}
          scratchOf={databases[0] ?? ''}
          errorAt={(index) => fieldRefusal(`databases.${index}`) ?? previewAt(index)}
          skipped={skipped}
        />
      ) : null}
      {hasDatabases ? (
        <Field label="Scope" group>
          {() => (
            <>
              <SegmentedControl
                aria-label="Scope"
                look="cards"
                segments={scopeSegments(projectName)}
                value={draft.scope}
                onValueChange={(scope) => update({ scope })}
              />
              <Hint>{fixedOnceAttached}</Hint>
            </>
          )}
        </Field>
      ) : null}
      <VariablesPart
        projectName={projectName}
        draft={draft}
        preview={preview}
        previewFailed={previewFailed}
        suggested={suggested}
        suggesting={suggesting}
        fieldRefusal={fieldRefusal}
        update={update}
      />
    </>
  );
};

/** Attach can be pressed: a settled preview that refuses nothing, and every database named. */
const canAttach = (
  current: Draft | null,
  shown: AttachPreview | undefined,
  settled: boolean,
  databases: ReadonlyArray<string>,
): boolean =>
  current !== null &&
  shown !== undefined &&
  settled &&
  !previewRefuses(shown) &&
  databases.every((name) => name !== '');

/**
 * The database names the fields show: the owner's, else the preview's default; with no preview to
 * name one (its read failed), one empty field to type a name in.
 */
const databasesOf = (
  current: Draft | null,
  shown: AttachPreview | undefined,
  previewFailed: boolean,
): ReadonlyArray<string> =>
  current?.databases ?? shown?.databases.map(({ name }) => name) ?? (previewFailed ? [''] : []);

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
  const attach = useAttach(projectId);
  const { current, shown, checking, previewError, suggested, suggesting, update } = useAttachDraft(
    projectId,
    enabled,
    () => attach.reset(),
  );
  const setting = enabled.find((service) => service.service === current?.service);
  const refusal = readRefusal(attach.error);
  const previewFailed = readRefusal(previewError);
  const databases = databasesOf(current, shown, previewFailed !== null);
  const instance = useAttachInstance(shown, projectId);
  const hasDatabases = shown?.env.some(({ carries }) => carries === 'database') === true;
  const ready = canAttach(current, shown, previewFailed === null && !checking, databases);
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
      description="The hub makes the databases, each with a user of its own, and hands the agents the connection details."
      focusFirstField
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {attach.isPending ? 'Close' : 'Cancel'}
          </Button>
          <Button
            disabled={!ready && !attach.isPending}
            aria-disabled={attach.isPending}
            onClick={save}
          >
            {attach.isPending
              ? 'Attaching…'
              : `Attach${shown === undefined ? '' : ` ${shown.label} ${shown.version}`}`}
          </Button>
        </>
      }
      notice={
        attach.isPending ? undefined : (
          <FootNotice refusal={refusal} preview={shown} instance={instance} />
        )
      }
      status={
        attach.isPending && shown !== undefined ? (
          <p className="m-0 text-small leading-[1.45] text-dim">
            <WaitingLine preview={shown} instance={instance} />
          </p>
        ) : null
      }
    >
      <Banner tone="warn" role="note">
        <b>{TESTING_ONLY.lead}</b> {TESTING_ONLY.rest}
      </Banner>
      {current === null || setting === undefined ? (
        <NoServices
          loading={view.data === undefined}
          error={view.isError ? view.error.message : null}
        />
      ) : (
        <AttachBody
          projectName={projectName}
          services={view.data?.services ?? []}
          setting={setting}
          draft={current}
          preview={shown}
          checking={checking}
          previewFailed={previewFailed}
          suggested={suggested}
          suggesting={suggesting}
          databases={databases}
          refusal={refusal}
          update={update}
        />
      )}
    </Dialog>
  );
};
