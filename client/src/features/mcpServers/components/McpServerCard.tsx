import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ToolChip } from '@/components/ui/ToolChip';

import { footMessage } from '../../secrets/components/dialogParts';
import { useServers } from '../../hostAccess/api/queries';
import { useTestMcpServer } from '../api/queries';
import { useNow } from '@/lib/clock';
import { authBadgeOf } from '../logic/connectionState';
import { McpDatabasePlace } from './McpDatabasePlace';
import { KindBadge } from './McpKindField';
import { McpTestState } from './McpTestState';
import type { McpServerView } from '@shared/validation/McpServer';

const cardLook =
  'flex flex-col gap-3 rounded-control bg-panel px-4 py-3.5 ring-1 ring-line ring-inset max-sm:[&_button]:min-h-11';

/** "attached to 2 agents", "attached to no agent yet". */
const attachedWords = (count: number): string => {
  if (count === 0) {
    return 'Not attached to any agent yet';
  }
  return `Attached to ${plural(count, 'agent')}`;
};

/**
 * Where a server is reached: its https address, or for one that runs on an SSH server that
 * server's name (the view holds only its id, so the name comes from the servers list), the port and
 * the path. A server missing from the list reads as its id until the list arrives.
 */
const placeWords = (server: McpServerView, serverNames: ReadonlyMap<number, string>): string => {
  if (server.ssh === null) {
    return server.url;
  }
  const name = serverNames.get(server.ssh.serverId) ?? `server ${server.ssh.serverId}`;
  return `SSH server ${name} · port ${server.ssh.port} · ${server.ssh.path}`;
};

/**
 * One remote MCP server: its name, address, how it signs in (never the key or token), who uses it,
 * its Test with the tools the last good one found, and Edit, which also holds Delete.
 */
export const McpServerCard = ({
  server,
  onEdit,
}: {
  readonly server: McpServerView;
  readonly onEdit: () => void;
}): ReactElement => {
  const test = useTestMcpServer();
  const sshServers = useServers();
  const serverNames = new Map((sshServers.data ?? []).map((row) => [row.id, row.name]));
  const badge = authBadgeOf(server, useNow());
  const { database } = server;
  const bastionName =
    database?.bastionServerId === null || database === null
      ? null
      : (serverNames.get(database.bastionServerId) ?? null);
  const headingId = `mcp-server-${server.id}`;
  const tools = server.testResult?.ok === true ? server.testResult.tools : [];
  return (
    <article aria-labelledby={headingId} className={cardLook}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="m-0 text-row leading-[1.3] font-medium">
          {server.name}
        </h4>
        {database === null ? (
          <Badge tone={badge.tone} size="sm">
            {badge.label}
          </Badge>
        ) : (
          <KindBadge kind={database.kind} />
        )}
        <span className="ml-auto flex flex-none gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            className="px-1.5"
            aria-label={`Edit ${server.name}`}
            onClick={onEdit}
          >
            Edit
          </Button>
        </span>
      </div>
      {database === null ? (
        <span className="font-mono text-small leading-[1.4] [overflow-wrap:anywhere] text-dim">
          {placeWords(server, serverNames)}
        </span>
      ) : (
        <McpDatabasePlace database={database} bastionName={bastionName} />
      )}
      <p className="m-0 text-label leading-[1.45] text-dim">
        {attachedWords(server.agentIds.length)}
      </p>
      {tools.length === 0 ? null : (
        <div className="grid gap-1.5">
          <span className="text-small leading-none text-dim">Tools it offers</span>
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Tools it offers">
            {tools.map((tool) => (
              <li key={tool.name} title={tool.description === '' ? undefined : tool.description}>
                <ToolChip mono>{tool.name}</ToolChip>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-2.5 border-t border-line pt-2.5">
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={test.isPending}
          onClick={() => {
            if (!test.isPending) {
              test.mutate(server.id);
            }
          }}
        >
          {server.testResult?.ok === false ? 'Test again' : 'Test'}
        </Button>
        <div className="min-w-0 flex-[1_1_180px] pt-1.5">
          <McpTestState
            server={server}
            testing={test.isPending}
            through={bastionName}
            failure={test.error === null ? null : footMessage(test.error)}
          />
        </div>
      </div>
    </article>
  );
};
