import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { useNow } from '@/lib/clock';
import { formatAgo } from '@/lib/duration';
import type { McpServerView } from '@shared/validation/McpServer';

/**
 * What the last Test of a server said, in one line: a Test on its way, why one could not run at
 * all, none since the server was saved or its url or key changed, a reachable server with its tool
 * count, or the failure the hub reported. The failure text is set in the prose colour with a red
 * mark, so it never rests on colour alone. Shared by the MCP servers page and the agent's MCP tab,
 * so a broken server reads the same in both.
 */
export const McpTestState = ({
  server,
  testing = false,
  failure = null,
}: {
  readonly server: McpServerView;
  /** A Test is on its way. */
  readonly testing?: boolean;
  /** Why the Test could not run at all (the hub refused it, or the connection dropped). */
  readonly failure?: string | null;
}): ReactElement => {
  const now = useNow();
  if (testing) {
    return (
      <span role="status" className="flex items-center gap-2 text-label leading-none text-dim">
        <Spinner size={12} label="Testing" />
        Connecting to {server.name}
      </span>
    );
  }
  if (failure !== null) {
    return (
      <span role="status" className="flex items-start gap-2 text-label leading-[1.35] text-prose">
        <span className="mt-[3px]">
          <StatusDot status="crit" label="failed" pulse={false} />
        </span>
        The test could not run: {failure}
      </span>
    );
  }
  if (server.testResult === null || server.testedAt === null) {
    return (
      <span role="status" className="text-small leading-none text-dim">
        Not tested yet
      </span>
    );
  }
  const ago = formatAgo(now - Date.parse(server.testedAt));
  if (server.testResult.ok) {
    const count = server.testResult.tools.length;
    return (
      <span role="status" className="flex items-center gap-2 text-label leading-[1.35] text-ok">
        <StatusDot status="ok" label="reachable" pulse={false} />
        Reachable · {count} {count === 1 ? 'tool' : 'tools'} · {ago}
      </span>
    );
  }
  return (
    <span role="status" className="flex items-start gap-2 text-label leading-[1.35] text-prose">
      <span className="mt-[3px]">
        <StatusDot status="crit" label="failed" pulse={false} />
      </span>
      <span>
        Failed: {server.testResult.error ?? 'no reason given'} · {ago}
      </span>
    </span>
  );
};
