import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import type { McpServerView } from '@shared/validation/McpServer';

import { useMcpServers } from './api/queries';
import { McpServerCard } from './components/McpServerCard';
import { McpServerDialog } from './components/McpServerDialog';

/** The dialog that is open: adding (`server` null) or editing one server. */
type OpenDialog = { readonly server: McpServerView | null } | null;

const byName = (a: McpServerView, b: McpServerView): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

const Header = ({ onAdd }: { readonly onAdd: (() => void) | null }): ReactElement => (
  <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
    <div className="flex max-w-[620px] min-w-0 flex-col gap-1.5">
      {/* where focus lands when the control that opened a dialog has gone (Dialog.tsx) */}
      <h1 data-focus-landing tabIndex={-1} className="m-0 text-title font-semibold outline-none">
        MCP servers
      </h1>
      <p className="m-0 text-ui leading-normal text-dim">
        Hosted MCP servers whose tools agents can use. The hub connects to a server for the agent,
        so the key never reaches an agent: it is sealed with the hub’s other secrets, and once saved
        it can be replaced or removed, never shown. Attach a server to an agent on the agent’s MCP
        tab in the Library.
      </p>
    </div>
    {onAdd === null ? null : (
      <Button variant="secondary" onClick={onAdd}>
        <Icon name="plus" size={14} />
        Add server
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
  const shell =
    'mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-4 pt-5 pb-10 sm:gap-6 sm:px-8 sm:pt-7 sm:pb-16';
  if (servers.isPending) {
    return (
      <div className="flex h-full">
        <Spinner className="m-auto" label="Loading the MCP servers" />
      </div>
    );
  }
  if (servers.isError && servers.data === undefined) {
    return (
      <div className={shell}>
        <Header onAdd={null} />
        <EmptyState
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
      {rows.length === 0 ? (
        <EmptyState
          title="No MCP servers yet"
          description="Add a hosted server such as Meshy with its address and API key, test it, then attach it to agents from their MCP tab."
          action={
            <Button onClick={addServer}>
              <Icon name="plus" size={14} />
              Add a server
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
        <McpServerDialog
          key={dialog.server?.id ?? 'new'}
          // the server as the list holds it now, so a push while the dialog is open shows
          server={
            dialog.server === null
              ? null
              : (rows.find((server) => server.id === dialog.server?.id) ?? dialog.server)
          }
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
};
