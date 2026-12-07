import { resolveBearerToken } from './bearerToken';
import type { BearerSubject } from './bearerToken';
import { connectRemote } from './remoteClient';
import { tunnelFetch } from './tunnel';
import type { RemoteConnect, RemoteConnection } from './remoteClient';

/*
 * Connects to one of the user's remote MCP servers with whatever it signs in with: resolves the
 * bearer token (bearerToken.ts), connects (remoteClient.ts), and, for an OAuth server that answers
 * 401, renews the access token once and connects once more. A failed renewal, or a server that
 * still refuses the fresh token, is a failed connection with the reason, never a connection with no
 * tools. A connection to an OAuth server also renews and retries a tool call that gets a 401
 * (reauthorizing). Nothing throws past here except a bug.
 */
export interface ConnectSubject extends BearerSubject {
  name: string;
  // both set: the server runs on this SSH server of the owner, on this loopback port (tunnel.ts)
  sshServerId: number | null;
  sshPort: number | null;
}

interface Live {
  connection: RemoteConnection;
  // the bearer token this connection was made with
  token: string;
}

/*
 * Wraps an OAuth server's connection so a tool call the server refuses with a 401 (the token died
 * after the connection was made: a turn runs for minutes) renews the token through the same
 * single-flight path, reconnects, and retries that one call once. Calls that 401 together share one
 * reconnection, and a call whose token was already replaced by another call's renewal just retries
 * on the new connection. A second 401 comes back as the tool error it is; a renewal or reconnection
 * that fails comes back as a tool error naming why. The tools and instructions are the first
 * connection's.
 */
const reauthorizing = (
  subject: ConnectSubject,
  first: Live,
  signal: AbortSignal | undefined,
): RemoteConnection => {
  let live = first;
  let swapping: Promise<Live | string> | null = null;

  const swapFrom = async (refused: Live): Promise<Live | string> => {
    const resolved = await resolveBearerToken(subject, { rejectedToken: refused.token });
    if (!resolved.ok) return resolved.error;
    if (resolved.token === null) return 'the server no longer has a sign-in';
    if (resolved.token === refused.token) return 'the renewed token is the one it refused';
    const connected = await connectOnce(subject, resolved.token, true, signal);
    if (!connected.ok) return connected.error;
    const next = { connection: connected.connection, token: resolved.token };
    live = next;
    await refused.connection.close();
    return next;
  };

  const renewed = async (refused: Live): Promise<Live | string> => {
    if (live !== refused) return live;
    swapping ??= swapFrom(refused).finally(() => {
      swapping = null;
    });
    return swapping;
  };

  const callChecked: RemoteConnection['callChecked'] = async (toolName, args) => {
    const used = live;
    const attempt = await used.connection.callChecked(toolName, args);
    if (!attempt.unauthorized) return attempt;
    const next = await renewed(used);
    if (typeof next === 'string') {
      return {
        unauthorized: false,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: `MCP server "${subject.name}" failed on ${toolName}: the access token was refused, and renewing it and reconnecting failed: ${next}`,
            },
          ],
        },
      };
    }
    return next.connection.callChecked(toolName, args);
  };

  return {
    tools: first.connection.tools,
    instructions: first.connection.instructions,
    callChecked,
    call: async (toolName, args) => (await callChecked(toolName, args)).result,
    close: async () => {
      await live.connection.close();
    },
  };
};

const connectOnce = async (
  subject: ConnectSubject,
  token: string | null,
  oauth: boolean,
  signal: AbortSignal | undefined,
): Promise<RemoteConnect> =>
  connectRemote(
    {
      name: subject.name,
      url: subject.url,
      bearerToken: token,
      bearerKind: oauth ? 'OAuth access token' : 'key',
      ...(subject.sshServerId === null || subject.sshPort === null
        ? {}
        : {
            fetch: tunnelFetch({
              userId: subject.userId,
              serverId: subject.sshServerId,
              port: subject.sshPort,
            }),
          }),
    },
    signal,
  );

export const connectServer = async (
  subject: ConnectSubject,
  signal?: AbortSignal,
): Promise<RemoteConnect> => {
  const first = await resolveBearerToken(subject);
  if (!first.ok) return { ok: false, error: first.error, unauthorized: false };
  let connected = await connectOnce(subject, first.token, first.oauth, signal);
  let usedToken = first.token;
  if (!connected.ok && connected.unauthorized && first.oauth && first.token !== null) {
    const second = await resolveBearerToken(subject, { rejectedToken: first.token });
    if (!second.ok) return { ok: false, error: second.error, unauthorized: false };
    connected = await connectOnce(subject, second.token, second.oauth, signal);
    usedToken = second.token;
  }
  if (!connected.ok || !first.oauth || usedToken === null) return connected;
  return {
    ok: true,
    connection: reauthorizing(
      subject,
      { connection: connected.connection, token: usedToken },
      signal,
    ),
  };
};
