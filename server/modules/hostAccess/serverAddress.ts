import { vetAddress } from './addressPolicy';
import { isHubAdmin } from './hubAdmin';

/*
 * The address policy's answer for one server's host, in words that are safe to show its user
 * (shared by the host-key fetch and the ssh tool). The policy resolves the host and may find an
 * internal address behind it: that address, and the resolver's own message, are shown only to the
 * hub admin, who is exempt from the blocklist anyway. Anyone else is told the host is refused, so a
 * server name pointed at the hub's own network cannot be used to map it.
 */

export type VettedServerAddress =
  | { ok: true; address: string }
  | { ok: false; kind: 'blockedAddress' | 'unreachable'; message: string };

export const vetServerAddress = async (
  userId: number,
  serverName: string,
  host: string,
): Promise<VettedServerAddress> => {
  const vetted = await vetAddress(userId, host);
  if (vetted.ok) return { ok: true, address: vetted.value.address };
  const admin = isHubAdmin(userId);
  const { error } = vetted;
  if (error.kind === 'blockedAddress') {
    return {
      ok: false,
      kind: 'blockedAddress',
      message: admin
        ? `The address of server "${serverName}" (${error.address}) is blocked by the address policy`
        : `The address of server "${serverName}" is one the hub may not connect to`,
    };
  }
  return {
    ok: false,
    kind: 'unreachable',
    message: admin
      ? `Server "${serverName}": ${error.detail}`
      : `The host of server "${serverName}" could not be resolved to an address the hub may use`,
  };
};
