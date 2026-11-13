import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { dayMonth } from '../../secrets/logic/format';
import { useServers } from '../api/queries';
import type { ServerRow } from '../api/types';
import { loginOf } from '../logic/serverState';
import { KeyDialog } from './KeyDialog';

const cardLook =
  'flex flex-col gap-2.5 rounded-control bg-panel px-4 py-3.5 ring-1 ring-line ring-inset';
const dashedLook =
  'flex flex-col items-start gap-2.5 rounded-control border border-dashed border-line-strong px-4 py-3.5';
const linkLook = 'text-acc underline decoration-acc-dash underline-offset-2';

const KeyCard = ({
  server,
  replacedAt,
  onOpen,
}: {
  readonly server: ServerRow;
  readonly replacedAt: number | undefined;
  readonly onOpen: () => void;
}): ReactElement => {
  const headingId = `server-key-${server.id}`;
  if (server.keyFingerprint === null) {
    return (
      <article aria-labelledby={headingId} className={dashedLook}>
        <div className="flex flex-wrap items-center gap-2">
          <h4 id={headingId} className="m-0 text-row leading-[1.3] font-medium">
            {server.name} has no key
          </h4>
          <span className="font-mono text-small text-dim">{loginOf(server)}</span>
        </div>
        <p className="m-0 text-small leading-[1.45] text-dim">
          Agents can’t connect to it until it has one.
        </p>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Set key for ${server.name}`}
          onClick={onOpen}
        >
          <Icon name="plus" size={13} />
          Set key
        </Button>
      </article>
    );
  }
  return (
    <article aria-labelledby={headingId} className={cardLook}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="m-0 text-row leading-[1.3] font-medium">
          {server.name}
        </h4>
        <span className="font-mono text-small text-dim">{loginOf(server)}</span>
      </div>
      <dl className="m-0 flex flex-wrap gap-x-6 gap-y-1 text-small leading-[1.3]">
        <div className="flex flex-wrap gap-x-1.5">
          <dt className="text-dim">Key</dt>
          <dd className="m-0 font-mono [overflow-wrap:anywhere]">{server.keyFingerprint}</dd>
        </div>
        <div className="flex gap-x-1.5">
          <dt className="text-dim">Updated</dt>
          <dd className="m-0 font-mono">{dayMonth(server.updatedAt)}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2.5 border-t border-line pt-2.5">
        {replacedAt === undefined ? null : (
          <span role="status" className="text-small text-ok">
            ✓ Key replaced. New fingerprint {server.keyFingerprint}
          </span>
        )}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Replace the key for ${server.name}`}
          onClick={onOpen}
        >
          Replace key
        </Button>
      </div>
    </article>
  );
};

/**
 * Settings › Secrets › Server access (2): one card per server of the signed-in user with its key's
 * fingerprint and Set or Replace. It reads the same servers as Settings › Toolchains › SSH and
 * sends the same key call, so both always show the same state; the key itself is never shown.
 */
export const ServerAccessGroup = (): ReactElement => {
  const servers = useServers();
  const [open, setOpen] = useState<ServerRow | null>(null);
  const [replacedAt, setReplacedAt] = useState<ReadonlyMap<number, number>>(new Map());
  const rows = [...(servers.data ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  const renderContent = (): ReactElement => {
    if (servers.isPending) {
      return <Spinner label="Loading your servers" />;
    }
    if (servers.isError && servers.data === undefined) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2.5 text-ui text-crit">
          ✕ Couldn’t load your servers: {describeFailure(servers.error).message}
          <Button variant="secondary" size="sm" onClick={() => inBackground(servers.refetch())}>
            Retry
          </Button>
        </div>
      );
    }
    if (rows.length === 0) {
      return (
        <div className={dashedLook}>
          <b className="text-row font-medium">No servers yet</b>
          <p className="m-0 text-label leading-normal text-prose">
            Servers are added in{' '}
            <Link to="/settings/toolchains#ssh" className={linkLook}>
              Settings › Toolchains › SSH
            </Link>
            ; their keys then show here.
          </p>
        </div>
      );
    }
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2.5 max-sm:grid-cols-1">
        {rows.map((server) => (
          <KeyCard
            key={server.id}
            server={server}
            replacedAt={server.hasKey ? replacedAt.get(server.id) : undefined}
            onOpen={() => setOpen(server)}
          />
        ))}
      </div>
    );
  };
  return (
    <section
      id="server-access"
      aria-labelledby="g-server-access"
      className="flex scroll-mt-4 flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h3 id="g-server-access" className="m-0 text-ui leading-[1.3] font-medium text-dim">
          Server access
        </h3>
        <Badge tone="outline" size="sm" className="border border-dashed">
          yours only
        </Badge>
        <span className="text-small leading-[1.3] text-dim">
          One key per server. Same keys as Settings › Toolchains › SSH.
        </span>
      </div>
      {renderContent()}
      {open === null ? null : (
        <KeyDialog
          // the server as the list holds it now, so a push while the dialog is open shows
          server={rows.find((server) => server.id === open.id) ?? open}
          onClose={() => setOpen(null)}
          onSaved={(saved) => setReplacedAt((held) => new Map(held).set(saved.id, Date.now()))}
        />
      )}
    </section>
  );
};
