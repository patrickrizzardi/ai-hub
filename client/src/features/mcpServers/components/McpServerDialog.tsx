import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Dialog } from '@/components/ui/Dialog';
import { useNow } from '@/lib/clock';

import {
  footAlert,
  footMessage,
  issueFor,
  joinNotices,
  useDeleteFlow,
} from '../../secrets/components/dialogParts';
import { useDeleteMcpServer } from '../api/queries';
import { connectionOf } from '../logic/connectionState';
import type { McpDraftState } from '../logic/useMcpDraft';
import type { OauthErrors, SignInAddress } from '../logic/oauthErrors';
import {
  addressesShownOf,
  addressesWrong,
  clientIdRequiredOf,
  oauthErrorsOf,
} from '../logic/oauthErrors';
import { useDiscovery } from '../logic/useDiscovery';
import { useMcpDraft } from '../logic/useMcpDraft';
import { useMcpSession } from '../logic/useMcpSession';
import { refusalForFoot, sshFieldPaths, sshServerError } from '../logic/sshErrors';
import { McpDialogFooter } from './McpDialogFooter';
import { AuthField, OauthSection } from './McpOauthFields';
import { AddressField, KeyFields, NameField } from './McpServerFields';
import { PlaceField, SshFields } from './McpSshFields';
import type { McpServerView } from '@shared/validation/McpServer';

const staticFields = [
  'name',
  'url',
  ...sshFieldPaths,
  'apiKey',
  'clientId',
  'clientSecret',
  'oauthSettings.scope',
  'oauthSettings.authorizeUrl',
  'oauthSettings.tokenUrl',
  'oauthSettings.registrationUrl',
  'oauthSettings.tokenPath',
];

const hostOf = (url: string): string => URL.parse(url.trim())?.host ?? url.trim();

/** The foot line that says why Save and Connect are held when an address is wrong. */
const addressNotice = (errors: OauthErrors): string | null => {
  const wrong = [
    errors.authorizeUrl === null ? null : 'Authorize URL',
    errors.tokenUrl === null ? null : 'Token URL',
    errors.registrationUrl === null ? null : 'Registration URL',
  ].filter((name) => name !== null);
  if (wrong.length === 0) {
    return null;
  }
  const names = wrong.join(wrong.length === 2 ? ' and ' : ', ');
  return `The ${names} ${wrong.length === 1 ? 'needs' : 'need'} fixing before the hub can save or connect.`;
};

const descriptionOf = (adding: boolean): string =>
  adding
    ? 'An MCP server whose tools agents can use, hosted at an address or running on one of your SSH servers. The hub connects to it for the agent, so agents never hold a key.'
    : 'Change where it runs or its sign-in, or delete it. A new address, place or sign-in clears its last Test.';

/**
 * Add a remote MCP server, or edit one and delete it. The draft is local to the dialog and nothing
 * is sent until Add or Save. With OAuth chosen, "Save and connect" saves the draft, then asks the
 * hub for the provider's sign-in and opens it in a new tab; the Connection row follows the hub's
 * push. The key and client secret are write-only. A save sends only the fields that changed, and
 * the hub's refusal lands under the field it names. Delete asks twice.
 */
export const McpServerDialog = ({
  server: opened,
  landedFailure = false,
  kindField,
  initialName,
  onNameChange,
  focusOn,
  onClose,
}: {
  readonly kindField?: ReactNode;
  readonly initialName?: string | undefined;
  readonly onNameChange?: (name: string) => void;
  readonly focusOn?: ((root: HTMLElement) => HTMLElement | null) | undefined;
  /** The server to edit; null adds one. */
  readonly server: McpServerView | null;
  /** Opened by a provider callback that failed: the failure is shown even over a working sign-in. */
  readonly landedFailure?: boolean;
  readonly onClose: () => void;
}): ReactElement => {
  const { draft, ...state } = useMcpDraft(opened, initialName);
  const sshChosen = draft.place === 'ssh';
  // a server on an SSH server has no sign-in, so the OAuth parts stay out of it
  const oauthOn = !sshChosen && draft.auth === 'oauth';
  const discovery = useDiscovery({ url: draft.url, active: oauthOn });
  const { phase } = discovery.view;
  const addressesShown = addressesShownOf(discovery.view);
  // while nothing is known of the server's sign-in, the addresses the draft holds are kept as they are
  const session = useMcpSession({
    opened,
    draft,
    sendAddresses: phase !== 'found',
    watching: oauthOn,
  });
  const { server } = session;
  const adding = server === null;
  const remove = useDeleteMcpServer();
  const [submitted, setSubmitted] = useState(false);
  const [blurred, setBlurred] = useState<ReadonlyArray<SignInAddress>>([]);
  const now = useNow();
  const clientIdRequired = clientIdRequiredOf(draft, discovery.view);
  const refusal = session.errors.start ?? session.errors.save;
  const sshProblem = sshChosen ? sshServerError(refusal) : null;
  const errorsFor = (checked: boolean): OauthErrors =>
    oauthErrorsOf({
      draft,
      addressesShown,
      clientIdRequired,
      blurred,
      submitted: checked,
      refusal,
    });
  const errors = errorsFor(submitted);
  const deletion = useDeleteFlow({
    thing: server?.name ?? 'this server',
    pending: remove.isPending,
    locked: session.saving,
    error: remove.error,
    onDelete: () => {
      if (server !== null) {
        remove.mutate(server.id, { onSuccess: onClose });
      }
    },
  });
  const connection = connectionOf({
    server,
    attempt: session.flow.attempt,
    disconnect: draft.disconnect,
    waitEnded: session.flow.waitEnded,
    landedFailure,
    now,
  });
  const connecting = connection.kind === 'connecting' || session.startPending;

  /** Marks the draft as submitted (errors show) and says whether an OAuth field holds it back. */
  const gate = (connect: boolean): boolean => {
    setSubmitted(true);
    if (!oauthOn) {
      return false;
    }
    const checked = errorsFor(true);
    return (
      addressesWrong(checked) ||
      checked.duplicateRowIds.size > 0 ||
      (connect && checked.clientId !== null)
    );
  };
  const extraParamPaths = draft.extraParams.map(
    (row) => `oauthSettings.extraParams.${row.name.trim()}`,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={adding ? 'Add MCP server' : `Edit ${server.name}`}
      description={descriptionOf(adding)}
      busy={session.saving || remove.isPending}
      tallForm
      focusFirstField
      focusOn={focusOn}
      footer={
        <McpDialogFooter
          deleteButton={adding ? null : deletion.button}
          adding={adding}
          oauthOn={oauthOn}
          connection={connection}
          connecting={connecting}
          saving={session.saving || remove.isPending}
          savable={session.savable}
          canConnect={draft.name.trim() !== '' && draft.url.trim() !== ''}
          onClose={onClose}
          onSave={() => session.save(gate, onClose)}
          onConnect={() => session.connect(gate)}
        />
      }
      notice={joinNotices(
        adding ? null : deletion.notice,
        footAlert(
          footMessage(refusalForFoot(refusal, sshChosen), [...staticFields, ...extraParamPaths]),
          true,
        ),
        footAlert(footMessage(session.errors.secret), true),
        footAlert(footMessage(remove.error), true),
        oauthOn ? footAlert(addressNotice(errors), true) : undefined,
      )}
    >
      <NameField
        value={draft.name}
        onChange={(name) => {
          state.set({ name });
          onNameChange?.(name);
        }}
        error={issueFor(refusal, 'name')}
      />
      {kindField}
      <PlaceField
        value={draft.place}
        onChange={(place) => {
          // a refusal of the old place (a 409 about the SSH server) must not outlive the switch
          session.forgetSaveRefusal();
          state.set({ place });
        }}
      />
      {sshChosen ? (
        <SshFields
          serverId={draft.sshServerId}
          port={draft.sshPort}
          path={draft.sshPath}
          onServerId={(sshServerId) => state.set({ sshServerId })}
          onPort={(sshPort) => state.set({ sshPort })}
          onPath={(sshPath) => state.set({ sshPath })}
          errors={{
            server: sshProblem,
            port: issueFor(refusal, 'ssh.port'),
            path: issueFor(refusal, 'ssh.path'),
          }}
        />
      ) : (
        <>
          <AddressField
            value={draft.url}
            onChange={(url) => state.set({ url })}
            onBlur={discovery.lookUp}
            error={issueFor(refusal, 'url')}
          />
          <AuthField value={draft.auth} onChange={state.setAuth} />
        </>
      )}
      {!sshChosen && draft.auth === 'key' ? (
        <KeyFields
          server={server}
          value={draft.newKey}
          onChange={(newKey) => state.set({ newKey })}
          choice={draft.keyChoice}
          onChoice={state.setKeyChoice}
          error={issueFor(refusal, 'apiKey')}
        />
      ) : null}
      {oauthOn ? (
        <OauthSection
          server={server}
          state={{ draft, ...state } satisfies McpDraftState}
          discovery={discovery.view}
          addressesShown={addressesShown}
          clientIdOptional={!clientIdRequired}
          errors={errors}
          onAddressBlur={(which) =>
            setBlurred((held) => (held.includes(which) ? held : [...held, which]))
          }
          connection={connection}
          host={hostOf(draft.url)}
          now={now}
          actions={{
            onReconnect: () => session.connect(gate),
            onDisconnect: () => state.set({ disconnect: true }),
            onKeepSignIn: () => state.set({ disconnect: false }),
            onOpenAgain: () => session.reopen(gate),
            onStopWaiting: session.flow.stop,
          }}
        />
      ) : null}
    </Dialog>
  );
};
