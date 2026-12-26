import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';
import { ToolChip } from '@/components/ui/ToolChip';
import { TokenSummary } from '@/components/ui/TokenSummary';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';
import type { McpServerView } from '@shared/validation/McpServer';

import { useMcpServers } from '../../mcpServers/api/queries';
import { McpTestState } from '../../mcpServers/components/McpTestState';
import { ChevronCell, NameCell, RowDetails, ScopeCell, TagCell } from '../components/ListParts';
import { byName } from '../logic/libraryLists';
import { McpRowNotes, McpToolWords, scopeOf, useBastionName } from './McpEntryParts';
import { toolColumns } from './ToolsTab';

const PHONE_QUERY = '(max-width: 767px)';
const phoneColumns = '16px minmax(0,1fr) 14px';

const McpRow = ({
  server,
  attached,
  phone,
  onToggle,
}: {
  readonly server: McpServerView;
  readonly attached: boolean;
  readonly phone: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const bastionName = useBastionName(server);
  const tools = server.testResult?.ok === true ? server.testResult.tools : [];
  return (
    <>
      <DenseRow
        columns={phone ? phoneColumns : toolColumns}
        checked={attached}
        onCheckedChange={onToggle}
        checkboxLabel={`${attached ? 'Detach' : 'Attach'} ${server.name}`}
        checkboxTip={
          attached
            ? 'Attached: the agent can use its tools. Untick to detach it.'
            : 'Not attached: the agent cannot use its tools. Tick to attach it.'
        }
        expanded={open}
        onSelect={() => setOpen(!open)}
      >
        <NameCell name={server.name} on={attached} notes={<McpRowNotes server={server} />} />
        {phone ? null : (
          <>
            <TagCell tag={attached ? 'attached' : ''} tip="The agent can use this server’s tools" />
            <ScopeCell>{scopeOf(server, bastionName)}</ScopeCell>
          </>
        )}
        <ChevronCell open={open} />
      </DenseRow>
      {open ? (
        <RowDetails>
          <McpTestState server={server} />
          {tools.length === 0 ? null : (
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Tools it offers">
              {tools.map((tool) => (
                <li key={tool.name}>
                  <ToolChip mono>{tool.name}</ToolChip>
                </li>
              ))}
            </ul>
          )}
          <span>
            <McpToolWords server={server} /> Add or edit it in{' '}
            <Link
              to="/settings/mcp"
              className="text-acc underline decoration-acc-dash underline-offset-2"
            >
              Settings › MCP servers
            </Link>
            .
          </span>
        </RowDetails>
      ) : null}
    </>
  );
};

/**
 * The remote MCP servers an agent may use: every server of the owner with a tick to attach or
 * detach it, and each server's last Test, so a broken one is visible here. The ticks are the
 * agent's draft and are saved with the rest of it.
 */
export const McpTab = ({
  mcpServerIds,
  onToggle,
}: {
  readonly mcpServerIds: ReadonlyArray<number>;
  readonly onToggle: (serverId: number, attach: boolean) => void;
}): ReactElement => {
  const servers = useMcpServers();
  const phone = useMediaQuery(PHONE_QUERY);
  if (servers.isPending) {
    return <Spinner label="Loading the MCP servers" />;
  }
  if (servers.isError && servers.data === undefined) {
    return (
      <EmptyState
        className="h-full"
        title="The MCP servers could not be loaded"
        description={servers.error.message}
        action={<Button onClick={() => inBackground(servers.refetch())}>Try again</Button>}
      />
    );
  }
  const rows = byName(servers.data);
  if (rows.length === 0) {
    return (
      <EmptyState
        className="h-full"
        title="No MCP servers yet"
        description="An agent can only use the MCP servers attached to it, and none exists yet."
        action={
          <Link
            to="/settings/mcp"
            className="text-ui text-acc underline decoration-acc-dash underline-offset-2"
          >
            Add one in Settings › MCP servers
          </Link>
        }
      />
    );
  }
  const attachedCount = rows.filter((server) => mcpServerIds.includes(server.id)).length;
  return (
    <>
      <TokenSummary>
        <b>{attachedCount}</b> attached · the agent can use the tools of these servers
      </TokenSummary>
      <DenseList label="MCP servers">
        <DenseHeaderRow columns={phone ? phoneColumns : toolColumns}>
          <span />
          <span>Server</span>
          {phone ? null : <span>State</span>}
          {phone ? null : <span>Address</span>}
          <span />
        </DenseHeaderRow>
        {rows.map((server) => (
          <McpRow
            key={server.id}
            server={server}
            attached={mcpServerIds.includes(server.id)}
            phone={phone}
            onToggle={() => onToggle(server.id, !mcpServerIds.includes(server.id))}
          />
        ))}
      </DenseList>
    </>
  );
};
