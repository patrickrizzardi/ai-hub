import type { ServerToolName } from '../../../shared/validation/Claude';
import { HubToolError } from '../claude/tools/contract';
import { grantsForCall } from './serverGrants';
import { sshSwitchOn } from './serverSeam';

/*
 * The check every server tool makes on each call (shared/validation/Claude.ts serverTools), before
 * it does anything: the grant is read again, so a run already going never keeps what the user has
 * since taken away, shortened or switched off. Refuses, with a reason that names what ended and
 * when, unless:
 *  - the user's SSH switch is on;
 *  - for server_list, the agent has some active grant; for server_observe and server_run, an active
 *    grant on the server the call names;
 *  - for server_run, that grant is at level 'admin'.
 * The newest grant for the pair decides, so a revoked grant replaced by a new one does not refuse.
 */

const shortName = (tool: ServerToolName): string => tool.replace('mcp__hub__', '');

export const assertServerCall = async (
  { userId, agentId }: { userId: number; agentId: number },
  tool: ServerToolName,
  serverId: number | null,
): Promise<void> => {
  const name = shortName(tool);
  if (!(await sshSwitchOn(userId))) {
    throw new HubToolError(
      `${name} is refused, so it runs nothing: SSH access is switched off for your user, so no server tool works. The owner switches it on in the server settings.`,
    );
  }
  if (tool === 'mcp__hub__server_list') {
    const grants = await grantsForCall(userId, agentId, null);
    if (grants.some(({ status }) => status === 'active')) return;
    throw new HubToolError(
      `${name} is refused, so it lists nothing: you have no active server grant. The owner grants an agent access to a server on its Tools tab.`,
    );
  }
  // no server named would read every server's grants and let the newest of any decide
  if (serverId === null) {
    throw new HubToolError(`${name} is refused, so it runs nothing: it names no server.`);
  }
  const newest = (await grantsForCall(userId, agentId, serverId)).at(-1);
  if (newest === undefined) {
    throw new HubToolError(
      `${name} is refused, so it runs nothing: you have no grant for server ${serverId}. The owner grants an agent access to a server on its Tools tab.`,
    );
  }
  if (newest.status !== 'active') {
    throw new HubToolError(
      `${name} is refused, so it runs nothing: ${newest.inactiveReason ?? 'the grant is not active'}. The owner can grant access again on your Tools tab.`,
    );
  }
  if (tool === 'mcp__hub__server_run' && newest.level !== 'admin') {
    throw new HubToolError(
      `${name} is refused, so it runs nothing: your grant on server ${newest.serverId} is observe-only. The owner can switch it to admin on your Tools tab.`,
    );
  }
};
