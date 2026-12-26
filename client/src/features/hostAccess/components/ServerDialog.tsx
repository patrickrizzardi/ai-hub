import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { TextInput } from '@/components/ui/TextInput';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { footAlert } from '../../secrets/components/dialogParts';
import { useCreateServer, useSetServerKey, useUpdateServer } from '../api/queries';
import type { HostKeyConfirmResult, KeySetResult, ServerRow } from '../api/types';
import { fieldRefusal } from '../logic/refusals';
import type { ServerDraft, ServerField, ServerProblems } from '../logic/serverForm';
import {
  emptyServerDraft,
  keyProblem,
  serverBody,
  serverFields,
  serverProblems,
  withProblem,
} from '../logic/serverForm';
import { FieldError, FieldHint } from './FieldNote';
import { KeyConnectStage } from './KeyConnectStage';
import { KeyField } from './KeyField';

const fieldLabels: Record<ServerField, string> = {
  name: 'Name',
  host: 'Host',
  port: 'Port',
  sshUser: 'SSH user',
  privateKey: 'Private key',
};

const draftOf = (server: ServerRow | null): ServerDraft =>
  server === null
    ? emptyServerDraft
    : {
        name: server.name,
        host: server.host,
        port: String(server.port),
        sshUser: server.sshUser,
        privateKey: '',
      };

/** The fields of `draft` that differ from the stored server, so a PATCH sends no more than changed. */
const changedBody = (
  draft: ServerDraft,
  server: ServerRow,
): Partial<ReturnType<typeof serverBody>> => {
  const body = serverBody(draft);
  return {
    ...(body.name === server.name ? {} : { name: body.name }),
    ...(body.host === server.host ? {} : { host: body.host }),
    ...(body.port === server.port ? {} : { port: body.port }),
    ...(body.sshUser === server.sshUser ? {} : { sshUser: body.sshUser }),
  };
};

const keyLabelFor = (stored: ServerRow | null, bastion: boolean): string => {
  if (stored === null) {
    return bastion ? 'Private key' : 'Private key (optional, you can set it later)';
  }
  return stored.hasKey ? 'New private key' : 'Private key';
};

const keyHintFor = (stored: ServerRow | null, sshUser: string): string => {
  if (stored === null) {
    return 'Kept sealed and never shown again: after saving you see only its fingerprint. The same key shows in Settings › Secrets › Server access.';
  }
  if (stored.hasKey) {
    return 'Leave it empty to keep the current key. Kept sealed and never shown again.';
  }
  return `${stored.name} has no key yet, so agents can’t connect. Paste the private key for ${sshUser}; after saving you see only its fingerprint.`;
};

const addTitleOf = (bastion: boolean): string => (bastion ? 'Add SSH server' : 'Add server');

const bastionDescription =
  'The same SSH server as in Settings › Toolchains › SSH. Once added it is picked as this database’s bastion.';

const submitLabelFor = (saving: boolean, stored: ServerRow | null, connecting: boolean): string => {
  if (saving) {
    return connecting ? 'Saving and connecting…' : 'Saving…';
  }
  return stored === null ? 'Add server' : 'Save server';
};

/**
 * Add or edit a server, and where its key is set or replaced (1f). One dialog for both: the draft
 * is local to it and nothing is sent until Add or Save. Every field is checked at once on submit,
 * with a summary linking to each; the hub is still the authority and its refusals land under the
 * field they name. A new server is created first and its key sent second (the one PUT that the
 * Secrets page sends too): if the key is refused the server stays saved and the dialog turns into
 * that server's edit, so a retry never creates it twice. `focusKey` opens on the key field, for
 * "Set key". `onSaved` tells the page which server was saved and whether its key was. A key sent
 * also connects: the dialog then stays open on what came back (the login, or the host key to
 * confirm: KeyConnectStage); without a key it closes on save.
 */
export const ServerDialog = ({
  server,
  focusKey = false,
  asBastion,
  onClose,
  onSaved,
}: {
  readonly server: ServerRow | null;
  readonly focusKey?: boolean;
  readonly asBastion?: { readonly onTrusted: (server: ServerRow) => void };
  readonly onClose: () => void;
  readonly onSaved: (server: ServerRow, keySet: boolean) => void;
}): ReactElement => {
  const create = useCreateServer();
  const update = useUpdateServer();
  const setKey = useSetServerKey();
  // the server this dialog edits: the one it was opened on, or the one its first save created
  const [stored, setStored] = useState<ServerRow | null>(server);
  const [draft, setDraft] = useState<ServerDraft>(() => draftOf(server));
  const [problems, setProblems] = useState<ServerProblems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [keyResult, setKeyResult] = useState<KeySetResult | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const edit = (field: ServerField, value: string): void => {
    setDraft((held) => ({ ...held, [field]: value }));
    setProblems((held) => withProblem(held, field, undefined));
  };
  const focusField = (field: ServerField): void =>
    body.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();

  const save = async (): Promise<void> => {
    const found = serverProblems(draft);
    if (asBastion !== undefined && stored === null && draft.privateKey.trim() === '') {
      found.privateKey = 'A bastion needs its private key: paste the one the hub signs in with.';
    }
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) {
      return;
    }
    setSaving(true);
    let target = stored;
    try {
      if (target === null) {
        target = await create.mutateAsync(serverBody(draft));
      } else {
        const changed = changedBody(draft, target);
        if (Object.keys(changed).length > 0) {
          target = await update.mutateAsync({ id: target.id, body: changed });
        }
      }
      setStored(target);
    } catch (error) {
      const refused = fieldRefusal(error);
      if (refused === null) {
        setFailure(describeFailure(error).message);
      } else {
        setProblems(withProblem({}, refused.field, refused.message));
      }
      setSaving(false);
      return;
    }
    const keyText = draft.privateKey.trim() === '' ? null : draft.privateKey;
    if (keyText !== null) {
      try {
        const keySet = await setKey.mutateAsync({ id: target.id, privateKey: keyText });
        target = keySet;
        setKeyResult(keySet);
        setDraft((held) => ({ ...held, privateKey: '' }));
      } catch (error) {
        const { message } = describeFailure(error);
        setProblems(withProblem({}, 'privateKey', message));
        onSaved(target, false);
        setSaving(false);
        return;
      }
    }
    onSaved(target, keyText !== null);
    setSaving(false);
    if (keyText === null) {
      onClose();
    }
  };

  const listed = serverFields.filter((field) => problems[field] !== undefined);
  const adding = stored === null;
  const keyHint = keyHintFor(stored, draft.sshUser);
  const keyLabel = keyLabelFor(stored, asBastion !== undefined);
  const submitLabel = submitLabelFor(saving, stored, draft.privateKey.trim() !== '');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={adding ? addTitleOf(asBastion !== undefined) : `Edit ${stored.name}`}
      {...(asBastion === undefined || !adding ? {} : { description: bastionDescription })}
      size={asBastion === undefined ? 'default' : 'narrow'}
      busy={saving}
      tallForm={asBastion !== undefined}
      focusFirstField
      focusOn={(root) => (focusKey ? root.querySelector<HTMLElement>('textarea') : null)}
      footer={
        keyResult === null ? (
          <>
            <Button variant="secondary" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => inBackground(save())}>
              {submitLabel}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
      notice={footAlert(failure)}
    >
      {keyResult === null ? null : (
        <KeyConnectStage
          result={keyResult}
          {...(asBastion === undefined
            ? {}
            : {
                confirmLabel: 'Trust and use as bastion',
                onConfirmed: (confirmed: HostKeyConfirmResult) => {
                  if (confirmed.connection.ok) {
                    asBastion.onTrusted(confirmed);
                    onClose();
                  }
                },
              })}
        />
      )}
      <div
        hidden={keyResult !== null}
        ref={body}
        className="grid gap-3.5"
        role="form"
        aria-label={adding ? 'Add server' : 'Edit server'}
      >
        {listed.length === 0 ? null : (
          <div
            role="alert"
            className="rounded-control bg-crit-wash px-3 py-2.5 text-ui leading-normal text-prose ring-1 ring-crit-edge ring-inset"
          >
            <b className="font-medium text-fg">
              Not saved: {listed.length} {listed.length === 1 ? 'field needs' : 'fields need'} a
              fix.
            </b>{' '}
            {listed.map((field, index) => (
              <span key={field}>
                {index === 0 ? '' : ' · '}
                <button
                  type="button"
                  className="border-0 bg-transparent p-0 text-acc underline decoration-acc-dash underline-offset-2"
                  onClick={() => focusField(field)}
                >
                  {fieldLabels[field]}
                </button>
              </span>
            ))}
          </div>
        )}
        <Field label="Name">
          {(controlId) => (
            <>
              <TextInput
                id={controlId}
                name="name"
                value={draft.name}
                className="max-w-[220px]"
                aria-invalid={problems.name !== undefined}
                aria-describedby={`${controlId}-note`}
                autoComplete="off"
                onChange={(event) => edit('name', event.target.value)}
              />
              {problems.name === undefined ? null : (
                <FieldError id={`${controlId}-note`}>{problems.name}</FieldError>
              )}
            </>
          )}
        </Field>
        <div className="grid grid-cols-[minmax(0,1fr)_110px] items-start gap-2.5">
          <Field label="Host">
            {(controlId) => (
              <>
                <TextInput
                  id={controlId}
                  name="host"
                  value={draft.host}
                  className="font-mono text-label"
                  placeholder="web2.example.net"
                  aria-invalid={problems.host !== undefined}
                  aria-describedby={`${controlId}-note`}
                  autoCapitalize="off"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => edit('host', event.target.value)}
                />
                {problems.host === undefined ? null : (
                  <FieldError id={`${controlId}-note`}>{problems.host}</FieldError>
                )}
              </>
            )}
          </Field>
          <Field label="Port">
            {(controlId) => (
              <>
                <TextInput
                  id={controlId}
                  name="port"
                  value={draft.port}
                  inputMode="numeric"
                  className="font-mono text-label"
                  aria-invalid={problems.port !== undefined}
                  aria-describedby={`${controlId}-note`}
                  autoComplete="off"
                  onChange={(event) => edit('port', event.target.value)}
                />
                {problems.port === undefined ? null : (
                  <FieldError id={`${controlId}-note`}>{problems.port}</FieldError>
                )}
              </>
            )}
          </Field>
        </div>
        <Field label="SSH user">
          {(controlId) => (
            <>
              <TextInput
                id={controlId}
                name="sshUser"
                value={draft.sshUser}
                className="max-w-[220px] font-mono text-label"
                placeholder="deploy"
                aria-invalid={problems.sshUser !== undefined}
                aria-describedby={`${controlId}-note`}
                autoCapitalize="off"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => edit('sshUser', event.target.value)}
              />
              {problems.sshUser === undefined ? (
                <FieldHint id={`${controlId}-note`}>
                  A user made for agents, with only the rights the work needs.
                </FieldHint>
              ) : (
                <FieldError id={`${controlId}-note`}>{problems.sshUser}</FieldError>
              )}
            </>
          )}
        </Field>
        {stored?.keyFingerprint === null || stored === null ? null : (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-dim">
            <span>Current key</span>
            <span className="font-mono [overflow-wrap:anywhere] text-prose">
              {stored.keyFingerprint}
            </span>
            {draft.privateKey === '' ? null : (
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-label text-acc underline decoration-acc-dash underline-offset-2"
                onClick={() => {
                  edit('privateKey', '');
                }}
              >
                Keep current key
              </button>
            )}
          </div>
        )}
        <KeyField
          label={keyLabel}
          value={draft.privateKey}
          onValueChange={(value) => edit('privateKey', value)}
          onBlur={() => {
            const problem = keyProblem(draft.privateKey);
            setProblems((held) => withProblem(held, 'privateKey', problem ?? undefined));
          }}
          problem={problems.privateKey}
          hint={keyHint}
        />
        {adding ? null : (
          <FieldHint>
            Changing host or port fetches the host key again: confirm it once more.
          </FieldHint>
        )}
      </div>
    </Dialog>
  );
};
