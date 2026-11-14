import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';

import type { HostKeyOffer, ServerRow } from '../api/types';
import { hostKeyFingerprint } from '../logic/serverState';

const checkCommand = 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub';

/** The compare-on-the-server line both host-key states end with. */
export const CheckHint = ({ confirmLine }: { readonly confirmLine: string }): ReactElement => (
  <span className="min-w-[260px] flex-1 text-small leading-normal text-dim">
    {confirmLine} <code className="font-mono text-prose">{checkCommand}</code>
  </span>
);

const fetchLabel = (fetching: boolean, changed: boolean): string => {
  if (fetching) {
    return 'Fetching…';
  }
  return changed ? 'Fetch the new key' : 'Fetch host key';
};

const confirmLabel = (confirming: boolean, changed: boolean): string => {
  if (confirming) {
    return 'Confirming…';
  }
  return changed ? 'Confirm new host key' : 'Confirm host key';
};

/** The host key the server offered; a changed one shows the key confirmed before, struck through. */
export const KeyBox = ({
  server,
  offer,
  changed,
}: {
  readonly server: ServerRow;
  readonly offer: HostKeyOffer;
  readonly changed: boolean;
}): ReactElement => {
  const [before, setBefore] = useState<string | null>(null);
  const { hostKey } = server;
  useEffect(() => {
    let current = true;
    if (!changed || hostKey === null) {
      setBefore(null);
      return undefined;
    }
    inBackground(
      hostKeyFingerprint(hostKey).then((fingerprint) => {
        if (current) {
          setBefore(fingerprint);
        }
      }),
    );
    return (): void => {
      current = false;
    };
  }, [changed, hostKey]);
  return (
    <div className="grid min-w-0 gap-1 rounded-control bg-bg px-3 py-2.5 font-mono text-small leading-normal [overflow-wrap:anywhere] text-prose ring-1 ring-line ring-inset">
      {before === null ? null : (
        <>
          <span className="font-sans text-dim">Confirmed before</span>
          <s className="text-dim">{before}</s>
        </>
      )}
      <span className="font-sans text-dim">
        {changed ? 'Now offered' : 'The server offered this host key'}
      </span>
      <span>
        {offer.keyType.toUpperCase()} {offer.fingerprint}
      </span>
    </div>
  );
};

/**
 * The host-key line under a server's row (1d, and 1a's staging). Two states:
 *  - first fetch: the key the server offered, compared by the user, then Confirm host key (the one
 *    solid button) or "Doesn't match" (drops the offer);
 *  - changed: the server is blocked for every agent. Confirming the new key is the risky choice, so
 *    its button is red-outlined, never solid. The new key is fetched first; the key confirmed before
 *    is shown struck through when the hub still holds it.
 * Nothing is pinned until Confirm: the hub re-fetches and pins only a key that matches.
 */
export const HostKeyPanel = ({
  server,
  changed,
  offer,
  fetching,
  confirming,
  failure,
  onFetch,
  onConfirm,
  onReject,
}: {
  readonly server: ServerRow;
  readonly changed: boolean;
  readonly offer: HostKeyOffer | null;
  readonly fetching: boolean;
  readonly confirming: boolean;
  readonly failure: string | null;
  readonly onFetch: () => void;
  readonly onConfirm: () => void;
  readonly onReject: () => void;
}): ReactElement => (
  <div
    className={`grid gap-2.5 px-3.5 pt-0.5 pb-3.5 ${changed ? 'shadow-[inset_2px_0_var(--color-crit)]' : 'shadow-[inset_2px_0_var(--color-warn)]'}`}
  >
    {changed ? (
      <div className="flex flex-wrap gap-2.5 rounded-control bg-crit-wash px-3 py-2.5 text-label leading-normal text-prose ring-1 ring-crit-edge ring-inset">
        <Icon name="close" size={13} className="mt-0.5 flex-none text-crit" />
        <span className="min-w-[240px] flex-1">
          <b className="font-medium text-fg">
            Host key changed. No agent can use {server.name} until you confirm the new key.
          </b>{' '}
          It changes when a server is rebuilt or its SSH is reinstalled. If neither happened,
          something may sit between the hub and the server: do not confirm.
        </span>
      </div>
    ) : null}
    {offer === null ? (
      <div className="flex flex-wrap items-center gap-2">
        <CheckHint
          confirmLine={
            changed
              ? 'Fetch the key it offers now, then compare it with the server’s own:'
              : 'Fetch the key it offers, then compare it with the server’s own:'
          }
        />
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={fetching}
          onClick={() => {
            if (!fetching) {
              onFetch();
            }
          }}
        >
          {fetchLabel(fetching, changed)}
        </Button>
      </div>
    ) : (
      <>
        <KeyBox server={server} offer={offer} changed={changed} />
        <div className="flex flex-wrap items-center gap-2">
          <CheckHint confirmLine="Compare it with the server’s own:" />
          <Button variant="secondary" size="sm" disabled={confirming} onClick={onReject}>
            Doesn’t match
          </Button>
          <Button
            variant={changed ? 'danger' : 'primary'}
            size="sm"
            disabled={confirming}
            onClick={onConfirm}
          >
            {confirmLabel(confirming, changed)}
          </Button>
        </div>
      </>
    )}
    {failure === null ? null : (
      <span role="alert" className="text-small leading-[1.4] text-crit">
        ✕ {failure}
      </span>
    )}
  </div>
);
