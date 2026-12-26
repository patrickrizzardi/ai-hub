import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';

import { useMcpServers } from './api/queries';
import { McpServerCard } from './components/McpServerCard';
import { McpEntryDialog } from './components/McpEntryDialog';
import type { ConnectLanding } from './logic/connectLanding';
import { landingWords, readLanding } from './logic/connectLanding';
import type { McpServerView } from '@shared/validation/McpServer';

/** The dialog that is open: adding (`server` null) or editing one server. */
type OpenDialog = {
  readonly server: McpServerView | null;
  /** The provider's callback sent the owner here with a failed Connect for this server. */
  readonly landedFailure?: boolean;
} | null;

const byName = (a: McpServerView, b: McpServerView): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

const emptyPanel =
  'rounded-control bg-surface py-14! ring-1 ring-line ring-inset max-sm:[&_button]:min-h-11 [&_p]:max-w-[52ch]';

const Header = ({ onAdd }: { readonly onAdd: (() => void) | null }): ReactElement => (
  <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 max-sm:[&_button]:min-h-11">
    <div className="flex max-w-[620px] min-w-0 flex-col gap-1.5">
      {/* where focus lands when the control that opened a dialog has gone (Dialog.tsx) */}
      <h1 data-focus-landing tabIndex={-1} className="m-0 text-title font-semibold outline-none">
        MCP servers
      </h1>
      <p className="m-0 text-ui leading-normal text-dim">
        MCP servers whose tools agents can use, hosted at an address or running on one of your SSH
        servers, and Postgres, MySQL and Redis databases agents can query, directly or through an
        SSH bastion. The hub connects for the agent, so a key or password never reaches an agent: it
        is sealed with the hub’s other secrets, and once saved it can be replaced or removed, never
        shown. Attach one to an agent on the agent’s MCP tab in the Library.
      </p>
    </div>
    {onAdd === null ? null : (
      <Button variant="secondary" onClick={onAdd}>
        <Icon name="plus" size={14} />
        Add server or database
      </Button>
    )}
  </header>
);

/**
 * Settings › MCP servers: the owner's remote MCP servers, each a card with its Test, and the
 * dialog that adds, edits and deletes them. Read over GET on load and kept live by the MCP
 * socket (the app shell's); each write swaps the hub's answer in with no refetch.
 */
export const McpServersPage = (): ReactElement => {
  const servers = useMcpServers();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [landed, setLanded] = useState<ConnectLanding | null>(null);
  const [query, setQuery] = useSearchParams();
  const serversLoaded = servers.data !== undefined;
  // the provider's callback sends the browser here: show the result once, then clean the address
  useEffect(() => {
    const landing = readLanding(query);
    if (landing === null || !serversLoaded) {
      return;
    }
    const server = servers.data.find((row) => row.id === landing.serverId) ?? null;
    if (server === null) {
      setLanded(landing);
    } else {
      setDialog({ server, landedFailure: !landing.ok });
    }
    setQuery({}, { replace: true });
  }, [query, serversLoaded]);
  const shell =
    'flex w-full flex-col gap-[clamp(20px,2vw,24px)] px-[clamp(16px,2.2vw,32px)] pt-[clamp(20px,2vw,28px)] pb-16';
  if (servers.isPending) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2.5 text-ui text-dim">
        <Spinner label="Loading the MCP servers" />
        Loading the MCP servers
      </div>
    );
  }
  if (servers.isError && servers.data === undefined) {
    return (
      <div className={shell}>
        <Header onAdd={null} />
        <EmptyState
          className={emptyPanel}
          title="The MCP servers could not be loaded"
          description={servers.error.message}
          action={<Button onClick={() => inBackground(servers.refetch())}>Try again</Button>}
        />
      </div>
    );
  }
  const rows = [...servers.data].sort(byName);
  const addServer = (): void => setDialog({ server: null });
  return (
    <div className={shell}>
      <Header onAdd={rows.length === 0 ? null : addServer} />
      {landed === null ? null : (
        <Banner tone={landed.ok ? 'ok' : 'crit'} role={landed.ok ? 'status' : 'alert'}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {landingWords(landed)}
            <Button variant="ghost" size="sm" onClick={() => setLanded(null)}>
              Dismiss
            </Button>
          </span>
        </Banner>
      )}
      {rows.length === 0 ? (
        <EmptyState
          className={emptyPanel}
          title="No MCP servers yet"
          description="Add a hosted server such as Meshy with its address and API key, or a Postgres, MySQL or Redis database, directly or through an SSH bastion. Test it, then attach it to agents from their MCP tab."
          action={
            <Button onClick={addServer}>
              <Icon name="plus" size={14} />
              Add a server or database
            </Button>
          }
        />
      ) : (
        <section
          aria-label="MCP servers"
          className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2.5 max-sm:grid-cols-1"
        >
          {rows.map((server) => (
            <McpServerCard key={server.id} server={server} onEdit={() => setDialog({ server })} />
          ))}
        </section>
      )}
      {dialog === null ? null : (
        <McpEntryDialog
          key={dialog.server?.id ?? 'new'}
          // the server as the list holds it now, so a push while the dialog is open shows
          server={
            dialog.server === null
              ? null
              : (rows.find((server) => server.id === dialog.server?.id) ?? dialog.server)
          }
          landedFailure={dialog.landedFailure === true}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
};
