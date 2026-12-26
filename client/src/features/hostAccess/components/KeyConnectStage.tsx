import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import { useConfirmHostKey } from '../api/queries';
import type { HostKeyConfirmResult, HostKeyOffer, KeyConnection, KeySetResult } from '../api/types';
import { connectedLine, failureNames, isRootLogin } from '../logic/connection';
import { codeOf, hostKeyRefusal } from '../logic/refusals';
import { CheckHint, KeyBox } from './HostKeyPanel';
import { RiskDialog } from './RiskDialog';

const hostKeyMovedWords =
  'The server’s host key changed while you compared it. Set the key again to fetch the new one.';

const ConnectionResult = ({
  connection,
  sshUser,
  onReadAdvice,
}: {
  readonly connection: KeyConnection;
  readonly sshUser: string;
  readonly onReadAdvice: () => void;
}): ReactElement => {
  if (!connection.ok) {
    return (
      <div
        role="alert"
        className="flex gap-2.5 rounded-control bg-crit-wash px-3 py-2.5 text-label leading-normal text-prose ring-1 ring-crit-edge ring-inset"
      >
        <Icon name="close" size={13} className="mt-0.5 flex-none text-crit" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <b className="font-medium text-fg">{failureNames[connection.kind]}.</b>{' '}
          {connection.message}
        </span>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-2 text-ui text-ok">
        <Icon name="check" size={13} className="flex-none" />
        <span>{connectedLine(sshUser, connection.uid)}</span>
      </div>
      {connection.root ? (
        <div className="flex flex-wrap items-center gap-2.5 rounded-control bg-warn-wash px-3 py-2.5 text-label leading-normal text-prose ring-1 ring-warn-hair ring-inset">
          <Icon name="warn" size={13} className="flex-none text-warn" />
          <span className="min-w-[200px] flex-1">
            <b className="font-medium text-fg">This login is root.</b> A user that is not root, with
            the least privileges the work needs, is the safer choice.
          </span>
          <Button variant="secondary" size="sm" onClick={onReadAdvice}>
            Read the advice
          </Button>
        </div>
      ) : null}
    </div>
  );
};

/**
 * What follows "Set key" in the same dialog, once the hub has saved the key (the key is saved
 * whatever comes next, and a line says so). Three outcomes of that one call:
 *  - the host key was confirmed: the login result, "Connected as deploy (uid 1001)" or the failure
 *    named in words;
 *  - not confirmed, the hub fetched it: the offered fingerprint and one button, "Confirm and
 *    connect" (red-outlined when the server's key changed, as the host-key panel draws it). The
 *    button pins the key and logs in; the result then replaces it. It cannot be skipped: nothing
 *    pins the key but that click;
 *  - not confirmed, the fetch failed: the failure, as a login failure is shown.
 * A uid 0 login shows the root advice in the popup of the first-connect advice; it never blocks.
 * Both key dialogs (the SSH entry's and Settings › Secrets) show this.
 */
export const KeyConnectStage = ({
  result,
  confirmLabel = 'Confirm and connect',
  onConfirmed,
}: {
  readonly result: KeySetResult;
  readonly confirmLabel?: string;
  readonly onConfirmed?: (confirmed: HostKeyConfirmResult) => void;
}): ReactElement => {
  const confirm = useConfirmHostKey(result.id);
  const [confirmed, setConfirmed] = useState<HostKeyConfirmResult | null>(null);
  const [offer, setOffer] = useState<HostKeyOffer | null>(result.hostKeyOffer);
  const [failure, setFailure] = useState<string | null>(null);
  const [adviceOpen, setAdviceOpen] = useState(
    result.connection !== null && isRootLogin(result.connection),
  );
  const server = confirmed ?? result;
  const connection = confirmed?.connection ?? result.connection;
  const changed = result.hostKeyChangedAt !== null;

  const confirmAndConnect = (): void => {
    if (offer === null) {
      return;
    }
    setFailure(null);
    confirm.mutate(offer.fingerprint, {
      onSuccess: (done) => {
        setConfirmed(done);
        setOffer(null);
        setAdviceOpen(isRootLogin(done.connection));
        onConfirmed?.(done);
      },
      onError: (error) => {
        if (codeOf(error) === 'hostKeyMismatch') {
          setOffer(null);
          setFailure(hostKeyMovedWords);
        } else {
          setFailure(hostKeyRefusal(error, server));
        }
      },
    });
  };

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-ok">
        <Icon name="check" size={13} className="flex-none" />
        <span>Key saved</span>
        {server.keyFingerprint === null ? null : (
          <span className="font-mono text-small [overflow-wrap:anywhere] text-dim">
            {server.keyFingerprint}
          </span>
        )}
      </div>
      {offer === null ? null : (
        <div className="grid gap-2.5">
          <KeyBox server={server} offer={offer} changed={changed} />
          <div className="flex flex-wrap items-center gap-2">
            <CheckHint confirmLine="Compare it with the server’s own, and confirm only if they match:" />
            <Button
              variant={changed ? 'danger' : 'primary'}
              size="sm"
              disabled={confirm.isPending}
              onClick={confirmAndConnect}
            >
              {confirm.isPending ? 'Connecting…' : confirmLabel}
            </Button>
          </div>
        </div>
      )}
      {confirm.isPending ? (
        <div className="flex items-center gap-2 text-ui text-dim">
          <Spinner size={12} label="Connecting" />
          <span>
            Connecting to {server.host}:{server.port}…
          </span>
        </div>
      ) : null}
      {connection === null ? null : (
        <ConnectionResult
          connection={connection}
          sshUser={server.sshUser}
          onReadAdvice={() => setAdviceOpen(true)}
        />
      )}
      {failure === null ? null : (
        <span role="alert" className="text-small leading-[1.4] text-crit">
          ✕ {failure}
        </span>
      )}
      {adviceOpen ? (
        <RiskDialog
          server={server}
          readOnly
          onClose={() => setAdviceOpen(false)}
          onContinue={() => setAdviceOpen(false)}
        />
      ) : null}
    </div>
  );
};
