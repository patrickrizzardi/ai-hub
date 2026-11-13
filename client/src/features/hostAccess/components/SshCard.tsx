import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { useServers, useSshSettings } from '../api/queries';
import type { ServerRow } from '../api/types';
import { CommandLog } from './CommandLog';
import { DeleteServerDialog } from './DeleteServerDialog';
import { ServerDialog } from './ServerDialog';
import { serverColumns, ServerEntry } from './ServerEntry';
import { SshSwitchRow } from './SshSwitchRow';

type OpenDialog =
  | { readonly kind: 'server'; readonly server: ServerRow | null; readonly focusKey: boolean }
  | { readonly kind: 'delete'; readonly server: ServerRow };

const cardLook = 'overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset';

/** A section inside the card, split from the one above by a hairline. */
const Section = ({
  title,
  action,
  note,
}: {
  readonly title: string;
  readonly action?: ReactElement;
  readonly note?: string;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-line px-3.5 pt-3 pb-2.5">
    <h3 className="m-0 text-label leading-[1.3] font-medium text-dim">{title}</h3>
    {note === undefined ? null : <span className="text-small leading-[1.4] text-dim">{note}</span>}
    <span className="flex-1" />
    {action}
  </div>
);

/**
 * Settings › Toolchains › SSH (1a, per user): the switch, the user's servers, and the command log.
 * Servers and the switch are read over GET on load and swapped with each write's answer; the
 * switch is off until the user turns it on, and its refusal is worded under it.
 */
export const SshCard = (): ReactElement => {
  const settings = useSshSettings();
  const servers = useServers();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  // when each server's key was set in this session, for the inline "key set" line
  const [keySetAt, setKeySetAt] = useState<ReadonlyMap<number, number>>(new Map());
  if (settings.isPending || servers.isPending) {
    return (
      <section id="ssh" aria-label="SSH to your servers" className={cardLook}>
        <div className="flex px-3.5 py-6">
          <Spinner className="m-auto" label="Loading your servers" />
        </div>
      </section>
    );
  }
  if (settings.isError || servers.isError) {
    const failure = settings.error ?? servers.error;
    return (
      <section id="ssh" aria-label="SSH to your servers" className={cardLook}>
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2.5 px-3.5 py-3 text-ui text-crit"
        >
          <span className="min-w-[240px] flex-1">
            ✕ Couldn’t load your SSH settings:{' '}
            {failure === null ? '' : describeFailure(failure).message}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              inBackground(settings.refetch());
              inBackground(servers.refetch());
            }}
          >
            Retry
          </Button>
        </div>
      </section>
    );
  }
  const enabled = settings.data.sshEnabled;
  const rows = [...servers.data].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  const noKeyAnywhere = rows.length > 0 && rows.every((server) => !server.hasKey);
  return (
    <section id="ssh" aria-label="SSH to your servers" className={`${cardLook} scroll-mt-4`}>
      <SshSwitchRow enabled={enabled} serverCount={rows.length} />
      {enabled && noKeyAnywhere ? (
        <div className="px-3.5 pb-3">
          <div className="flex flex-wrap items-start gap-2.5 rounded-control bg-acc-wash px-3 py-2.5 text-label leading-normal text-prose ring-1 ring-acc-hair ring-inset">
            <Icon name="info" size={13} className="mt-0.5 flex-none text-acc" />
            <span className="min-w-[240px] flex-1">
              <b className="font-medium text-fg">None of your servers has a key yet,</b> so agents
              can’t connect. Set one on each server below, or in{' '}
              <Link
                to="/settings/secrets#server-access"
                className="text-acc underline decoration-acc-dash underline-offset-2"
              >
                Settings › Secrets › Server access
              </Link>
              .
            </span>
          </div>
        </div>
      ) : null}
      <Section
        title="Your servers"
        action={
          <Button
            variant="secondary"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => setDialog({ kind: 'server', server: null, focusKey: false })}
          >
            <Icon name="plus" size={12} />
            Add server
          </Button>
        }
      />
      {rows.length === 0 ? (
        <div className="grid justify-items-start gap-1.5 border-t border-line px-3.5 py-5">
          <b className="text-row font-medium">No servers yet</b>
          <p className="m-0 max-w-[60ch] text-label leading-normal text-prose">
            Add a server with its host, port, SSH user and key. Then give an agent access to your
            servers on its Tools tab.
          </p>
        </div>
      ) : (
        <div role="table" aria-label="Your servers">
          <div
            role="row"
            className={`hidden h-[30px] items-center gap-x-3 px-3.5 text-meta font-medium text-dim sm:grid ${serverColumns}`}
          >
            <span role="columnheader">Server</span>
            <span role="columnheader">Login</span>
            <span role="columnheader">Key</span>
            <span role="columnheader" className="sr-only">
              Actions
            </span>
          </div>
          {rows.map((server) => (
            <ServerEntry
              key={server.id}
              server={server}
              keySetAt={keySetAt.get(server.id) ?? null}
              onEdit={(focusKey) => setDialog({ kind: 'server', server, focusKey })}
              onDelete={() => setDialog({ kind: 'delete', server })}
            />
          ))}
        </div>
      )}
      <CommandLog servers={rows} />
      {dialog?.kind === 'server' ? (
        <ServerDialog
          key={dialog.server?.id ?? 'new'}
          server={dialog.server}
          focusKey={dialog.focusKey}
          onClose={() => setDialog(null)}
          onSaved={(saved, keySet) => {
            if (keySet) {
              setKeySetAt((held) => new Map(held).set(saved.id, Date.now()));
            }
          }}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteServerDialog server={dialog.server} onClose={() => setDialog(null)} />
      ) : null}
    </section>
  );
};
