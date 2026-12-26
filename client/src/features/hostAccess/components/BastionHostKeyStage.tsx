import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';

import { useConfirmHostKey } from '../api/queries';
import type { HostKeyConfirmResult, HostKeyOffer, KeyConnection, ServerRow } from '../api/types';
import { codeOf, hostKeyRefusal } from '../logic/refusals';
import { ConnectionResult } from './KeyConnectStage';

export interface BastionStage {
  readonly server: ServerRow;
  readonly offer: HostKeyOffer | null;
  readonly connection: KeyConnection | null;
  readonly failure: string | null;
  readonly trusting: boolean;
}

export const bastionStageTitle = 'Confirm the host key';

export const bastionStageDescription =
  'The hub saves the key and refuses a host that later shows another.';

const hostKeyMovedWords =
  'The server’s host key changed while you compared it. Go back and add the server again.';

export const BastionHostKeyBody = ({ stage }: { readonly stage: BastionStage }): ReactElement => (
  <div className="grid gap-3.5">
    <p className="m-0 text-ui leading-normal text-prose">
      Check this fingerprint against the one the bastion shows (
      <code className="font-mono text-label">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>
      ) before you trust it.
    </p>
    {stage.offer === null ? null : (
      <div className="grid gap-1.5">
        <span className="text-label text-dim">Host key of {stage.server.host}</span>
        <div className="rounded-control bg-bg px-3 py-2.5 font-mono text-small leading-normal [overflow-wrap:anywhere] text-prose ring-1 ring-line ring-inset">
          {stage.offer.keyType.replace(/^ssh-/, '').toUpperCase()} · {stage.offer.fingerprint}
        </div>
      </div>
    )}
    {stage.trusting ? (
      <div className="flex items-center gap-2 text-ui text-dim">
        <Spinner size={12} label="Connecting" />
        <span>
          Connecting to {stage.server.host}:{stage.server.port}…
        </span>
      </div>
    ) : null}
    {stage.connection === null ? null : (
      <ConnectionResult
        connection={stage.connection}
        sshUser={stage.server.sshUser}
        onReadAdvice={() => undefined}
      />
    )}
    {stage.failure === null ? null : (
      <span role="alert" className="text-small leading-[1.4] text-crit">
        ✕ {stage.failure}
      </span>
    )}
  </div>
);

export const BastionHostKeyFooter = ({
  stage,
  leaving,
  onBack,
  onTrusting,
  onLoginFailed,
  onFailed,
  onTrusted,
}: {
  readonly stage: BastionStage;
  readonly leaving: boolean;
  readonly onBack: () => void;
  readonly onTrusting: () => void;
  readonly onLoginFailed: (connection: KeyConnection) => void;
  readonly onFailed: (message: string) => void;
  readonly onTrusted: (trusted: HostKeyConfirmResult) => void;
}): ReactElement => {
  const confirm = useConfirmHostKey(stage.server.id);
  const trust = (): void => {
    if (stage.offer === null) {
      return;
    }
    onTrusting();
    confirm.mutate(stage.offer.fingerprint, {
      onSuccess: (done) => {
        if (done.connection.ok) {
          onTrusted(done);
        } else {
          onLoginFailed(done.connection);
        }
      },
      onError: (error) =>
        onFailed(
          codeOf(error) === 'hostKeyMismatch'
            ? hostKeyMovedWords
            : hostKeyRefusal(error, stage.server),
        ),
    });
  };
  return (
    <>
      <Button variant="ghost" disabled={stage.trusting || leaving} onClick={onBack}>
        Back
      </Button>
      {stage.offer === null ? null : (
        <Button disabled={stage.trusting || leaving} onClick={trust}>
          {stage.trusting ? 'Connecting…' : 'Trust and use as bastion'}
        </Button>
      )}
    </>
  );
};
