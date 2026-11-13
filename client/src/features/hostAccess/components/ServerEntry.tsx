import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Menu } from '@/components/ui/Menu';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';

import { useConfirmHostKey, useFetchHostKey } from '../api/queries';
import type { HostKeyOffer, ServerRow } from '../api/types';
import { hostKeyRefusal } from '../logic/refusals';
import { hostKeyState, loginOf, shortFingerprint } from '../logic/serverState';
import { HostKeyPanel } from './HostKeyPanel';
import { RiskDialog } from './RiskDialog';

/** The grid of the servers table: Server, Login, Key, actions; the phone stacks them. */
export const serverColumns =
  'sm:grid-cols-[minmax(110px,1fr)_minmax(150px,1.3fr)_minmax(140px,1fr)_auto]';

const hostKeyWords = {
  confirmed: 'host key confirmed',
  unconfirmed: 'host key not confirmed',
  changed: 'host key changed',
} as const;

/** A refused fetch or confirm, when there is no panel to hold it. */
const PanelFailure = ({ failure }: { readonly failure: string | null }): ReactElement | null =>
  failure === null ? null : (
    <span role="alert" className="block px-3.5 pb-3 text-small leading-[1.4] text-crit">
      ✕ {failure}
    </span>
  );

/**
 * One server of the table: its row and, under it, the host-key line when the key waits for the
 * user (fetch, compare, confirm) or changed. The first fetch on a server shows the non-root advice
 * once (advice only: its dismiss records it and the fetch goes on). A fetched key is local to the
 * row, never pinned until Confirm; what the hub answers to the confirm replaces the row.
 */
export const ServerEntry = ({
  server,
  keySetAt,
  onEdit,
  onDelete,
}: {
  readonly server: ServerRow;
  /** When the key was set in this session, for the "✓ key set" line beside the fingerprint. */
  readonly keySetAt: number | null;
  readonly onEdit: (focusKey: boolean) => void;
  readonly onDelete: () => void;
}): ReactElement => {
  const fetchKey = useFetchHostKey(server.id);
  const confirm = useConfirmHostKey(server.id);
  const [offer, setOffer] = useState<HostKeyOffer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [risk, setRisk] = useState<'ask' | 'read' | null>(null);
  const state = hostKeyState(server);
  const needsPanel = state !== 'confirmed' && server.hasKey;

  const fetchNow = (): void => {
    setFailure(null);
    fetchKey.mutate(undefined, {
      onSuccess: setOffer,
      onError: (error) => setFailure(hostKeyRefusal(error, server)),
    });
  };
  // the first connection to a server shows the advice once; it never blocks the fetch
  const startFetch = (): void => {
    if (server.riskAcknowledgedAt === null) {
      setRisk('ask');
    } else {
      fetchNow();
    }
  };
  const showPanel = needsPanel && (offer !== null || state === 'changed');
  const login = loginOf(server);
  const flag = state === 'changed' ? 'shadow-[inset_2px_0_var(--color-crit)]' : undefined;

  return (
    <>
      <div
        className={cx(
          'grid gap-x-3 gap-y-1.5 border-t border-line px-3.5 py-2.5 text-ui sm:items-center',
          serverColumns,
          flag,
        )}
      >
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <b className="font-medium">{server.name}</b>
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-mono text-label">{login}</span>
          <small className="block text-meta leading-[1.4] text-dim">
            port {server.port} ·{' '}
            <span className={state === 'changed' ? 'text-crit' : undefined}>
              {hostKeyWords[state]}
            </span>
          </small>
        </div>
        <div className="min-w-0">
          {server.keyFingerprint === null ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-label text-dim">No key</span>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Set key for ${server.name}`}
                onClick={() => onEdit(true)}
              >
                Set key
              </Button>
            </div>
          ) : (
            <>
              <span
                className="font-mono text-meta [overflow-wrap:anywhere] text-prose"
                title={server.keyFingerprint}
              >
                {shortFingerprint(server.keyFingerprint)}
              </span>
              {keySetAt === null ? null : (
                <small className="block text-meta leading-[1.4] text-ok">
                  ✓ key set{' '}
                  {new Date(keySetAt).toLocaleTimeString('en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:justify-end max-sm:[&_button]:min-h-11">
          {state === 'unconfirmed' && server.hasKey && offer === null ? (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Fetch the host key of ${server.name}`}
              aria-disabled={fetchKey.isPending}
              onClick={() => {
                if (!fetchKey.isPending) {
                  startFetch();
                }
              }}
            >
              {fetchKey.isPending ? 'Fetching…' : 'Fetch host key'}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Edit ${server.name}`}
            onClick={() => onEdit(false)}
          >
            Edit
          </Button>
          <Menu
            aria-label={`More for ${server.name}`}
            align="end"
            width="w-[200px]"
            plain
            trigger={
              <Button
                variant="secondary"
                size="sm"
                aria-label={`More for ${server.name}`}
                className="px-2.5"
              >
                ⋯
              </Button>
            }
            items={[
              {
                label: server.hasKey ? 'Replace key' : 'Set key',
                onSelect: () => onEdit(true),
              },
              {
                label: 'Copy login',
                onSelect: () => inBackground(navigator.clipboard.writeText(login)),
              },
              ...(server.riskAcknowledgedAt === null
                ? []
                : [{ label: 'Read the advice again', onSelect: () => setRisk('read') }]),
              {
                label: 'Delete server…',
                tone: 'danger' as const,
                separatorBefore: true,
                onSelect: onDelete,
              },
            ]}
          />
        </div>
      </div>
      {showPanel ? (
        <HostKeyPanel
          server={server}
          changed={state === 'changed'}
          offer={offer}
          fetching={fetchKey.isPending}
          confirming={confirm.isPending}
          failure={failure}
          onFetch={startFetch}
          onConfirm={() => {
            if (offer === null) {
              return;
            }
            setFailure(null);
            confirm.mutate(offer.fingerprint, {
              onSuccess: () => setOffer(null),
              onError: (error) => {
                setFailure(hostKeyRefusal(error, server));
                // a key that moved between fetch and confirm is compared again from a fresh fetch
                setOffer(null);
              },
            });
          }}
          onReject={() => {
            setOffer(null);
            setFailure(null);
          }}
        />
      ) : (
        <PanelFailure failure={failure} />
      )}
      {risk === null ? null : (
        <RiskDialog
          server={server}
          readOnly={risk === 'read'}
          onClose={() => setRisk(null)}
          onContinue={() => {
            setRisk(null);
            if (risk === 'ask') {
              fetchNow();
            }
          }}
        />
      )}
    </>
  );
};
