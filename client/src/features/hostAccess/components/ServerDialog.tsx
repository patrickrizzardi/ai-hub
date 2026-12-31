import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { footAlert } from '../../secrets/components/dialogParts';
import { useCreateServer, useDeleteServer, useSetServerKey, useUpdateServer } from '../api/queries';
import type { HostKeyConfirmResult, KeySetResult, ServerRow } from '../api/types';
import { hostKeyReadFailure } from '../logic/bastionStage';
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
import type { BastionStage } from './BastionHostKeyStage';
import {
  BastionHostKeyBody,
  BastionHostKeyFooter,
  bastionStageDescription,
  bastionStageTitle,
} from './BastionHostKeyStage';
import { KeyConnectStage } from './KeyConnectStage';
import { ServerFormFields } from './ServerFormFields';
import { LINK_CLASS_TIGHT } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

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

const bastionKeyHint =
  'Sealed once saved, never shown again. Its public half goes in the bastion’s authorized_keys.';

const keyHintFor = (stored: ServerRow | null, sshUser: string, bastion: boolean): string => {
  if (stored === null) {
    if (bastion) {
      return bastionKeyHint;
    }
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
  const remove = useDeleteServer();
  // the server this dialog edits: the one it was opened on, or the one its first save created
  const [stored, setStored] = useState<ServerRow | null>(server);
  const [draft, setDraft] = useState<ServerDraft>(() => draftOf(server));
  const [problems, setProblems] = useState<ServerProblems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [keyResult, setKeyResult] = useState<KeySetResult | null>(null);
  const [stage, setStage] = useState<BastionStage | null>(null);
  const [scanFailure, setScanFailure] = useState<string | null>(null);
  const leftStage = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const edit = (field: ServerField, value: string): void => {
    setDraft((held) => ({ ...held, [field]: value }));
    setProblems((held) => withProblem(held, field, undefined));
  };
  const focusField = (field: ServerField): void =>
    body.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
  useEffect(() => {
    if (stage === null && leftStage.current) {
      leftStage.current = false;
      focusField('name');
    }
  }, [stage]);

  const discardSaved = async (saved: ServerRow): Promise<boolean> => {
    try {
      await remove.mutateAsync(saved.id);
      setStored(null);
      return true;
    } catch (error) {
      setFailure(
        `${describeFailure(error).message} “${saved.name}” is still saved: remove it in Settings › Toolchains › SSH.`,
      );
      return false;
    }
  };

  const leaveStage = async (andClose: boolean): Promise<void> => {
    if (stage === null) {
      return;
    }
    setSaving(true);
    setFailure(null);
    const undone = await discardSaved(stage.server);
    setSaving(false);
    if (!undone) {
      return;
    }
    if (andClose) {
      onClose();
      return;
    }
    leftStage.current = true;
    setStage(null);
  };

  const saveFields = async (): Promise<ServerRow | null> => {
    try {
      let target = stored;
      if (target === null) {
        target = await create.mutateAsync(serverBody(draft));
      } else {
        const changed = changedBody(draft, target);
        if (Object.keys(changed).length > 0) {
          target = await update.mutateAsync({ id: target.id, body: changed });
        }
      }
      setStored(target);
      return target;
    } catch (error) {
      const refused = fieldRefusal(error);
      if (refused === null) {
        setFailure(describeFailure(error).message);
      } else {
        setProblems(withProblem({}, refused.field, refused.message));
      }
      return null;
    }
  };

  const keyAnswer = async (
    id: number,
    privateKey: string,
  ): Promise<{ readonly keySet: KeySetResult } | { readonly message: string }> => {
    try {
      return { keySet: await setKey.mutateAsync({ id, privateKey }) };
    } catch (error) {
      return { message: describeFailure(error).message };
    }
  };

  const sendBastionKey = async (target: ServerRow, keyText: string): Promise<void> => {
    const answer = await keyAnswer(target.id, keyText);
    if ('message' in answer) {
      await discardSaved(target);
      setProblems(withProblem({}, 'privateKey', answer.message));
      return;
    }
    const { keySet } = answer;
    if (keySet.hostKeyOffer === null) {
      setScanFailure(hostKeyReadFailure(keySet.connection));
      await discardSaved(keySet);
      return;
    }
    setStage({
      server: keySet,
      offer: keySet.hostKeyOffer,
      connection: null,
      failure: null,
      trusting: false,
    });
  };

  const sendKey = async (target: ServerRow, keyText: string): Promise<void> => {
    const answer = await keyAnswer(target.id, keyText);
    if ('message' in answer) {
      setProblems(withProblem({}, 'privateKey', answer.message));
      onSaved(target, false);
      return;
    }
    setKeyResult(answer.keySet);
    setDraft((held) => ({ ...held, privateKey: '' }));
    onSaved(answer.keySet, true);
  };

  const save = async (): Promise<void> => {
    const found = serverProblems(draft);
    if (asBastion !== undefined && stored === null && draft.privateKey.trim() === '') {
      found.privateKey = 'A bastion needs its private key: paste the one the hub signs in with.';
    }
    setProblems(found);
    setFailure(null);
    setScanFailure(null);
    if (Object.keys(found).length > 0) {
      return;
    }
    setSaving(true);
    const target = await saveFields();
    const keyText = draft.privateKey.trim() === '' ? null : draft.privateKey;
    if (target === null) {
      setSaving(false);
      return;
    }
    if (keyText === null) {
      onSaved(target, false);
      setSaving(false);
      onClose();
      return;
    }
    await (asBastion === undefined ? sendKey(target, keyText) : sendBastionKey(target, keyText));
    setSaving(false);
  };

  const listed = serverFields.filter((field) => problems[field] !== undefined);
  const adding = stored === null;
  const formTitle = adding ? addTitleOf(asBastion !== undefined) : `Edit ${stored.name}`;
  const formDescription = asBastion === undefined || !adding ? undefined : bastionDescription;
  const keyHint = keyHintFor(stored, draft.sshUser, asBastion !== undefined);
  const keyLabel = keyLabelFor(stored, asBastion !== undefined);
  const submitLabel = submitLabelFor(saving, stored, draft.privateKey.trim() !== '');
  const formFooter =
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
    );
  const dialogTitle = stage === null ? formTitle : bastionStageTitle;
  const dialogDescription = stage === null ? formDescription : bastionStageDescription;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) {
          return;
        }
        if (stage === null) {
          onClose();
        } else {
          inBackground(leaveStage(true));
        }
      }}
      title={dialogTitle}
      {...(dialogDescription === undefined ? {} : { description: dialogDescription })}
      size={asBastion === undefined ? 'default' : 'narrow'}
      busy={saving || stage?.trusting === true}
      tallForm={asBastion !== undefined}
      focusFirstField
      focusOn={(root) => (focusKey ? root.querySelector<HTMLElement>('textarea') : null)}
      footer={
        stage === null ? (
          formFooter
        ) : (
          <BastionHostKeyFooter
            stage={stage}
            leaving={saving}
            onBack={() => inBackground(leaveStage(false))}
            onTrusting={() => setStage({ ...stage, trusting: true, failure: null })}
            onLoginFailed={(connection) =>
              setStage({ ...stage, offer: null, trusting: false, connection })
            }
            onFailed={(message) =>
              setStage({ ...stage, offer: null, trusting: false, failure: message })
            }
            onTrusted={(trusted: HostKeyConfirmResult) => {
              asBastion?.onTrusted(trusted);
              onClose();
            }}
          />
        )
      }
      notice={footAlert(failure)}
    >
      {keyResult === null ? null : <KeyConnectStage result={keyResult} />}
      {stage === null ? null : <BastionHostKeyBody stage={stage} />}
      <div
        hidden={keyResult !== null || stage !== null}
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
                  className={cx(LINK_CLASS_TIGHT, 'border-0 bg-transparent p-0')}
                  onClick={() => focusField(field)}
                >
                  {fieldLabels[field]}
                </button>
              </span>
            ))}
          </div>
        )}
        <ServerFormFields
          draft={draft}
          problems={problems}
          stored={stored}
          keyLabel={keyLabel}
          keyHint={keyHint}
          onEdit={edit}
          onKeyBlur={() => {
            const problem = keyProblem(draft.privateKey);
            setProblems((held) => withProblem(held, 'privateKey', problem ?? undefined));
          }}
        />
        {scanFailure === null ? null : (
          <div
            role="alert"
            className="flex gap-2.5 rounded-control bg-crit-wash px-3 py-2.5 text-label leading-normal text-prose ring-1 ring-crit-edge ring-inset"
          >
            <Icon name="close" size={13} className="mt-0.5 flex-none text-crit" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{scanFailure}</span>
          </div>
        )}
      </div>
    </Dialog>
  );
};
