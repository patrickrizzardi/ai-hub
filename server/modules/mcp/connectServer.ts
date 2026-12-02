import { resolveBearerToken } from './bearerToken';
import type { BearerSubject } from './bearerToken';
import { connectRemote } from './remoteClient';
import type { RemoteConnect } from './remoteClient';

/*
 * Connects to one of the user's remote MCP servers with whatever it signs in with: resolves the
 * bearer token (bearerToken.ts), connects (remoteClient.ts), and, for an OAuth server that answers
 * 401, renews the access token once and connects once more. A failed renewal, or a server that
 * still refuses the fresh token, is a failed connection with the reason, never a connection with no
 * tools. Nothing throws past here except a bug.
 */
export interface ConnectSubject extends BearerSubject {
  name: string;
}

export const connectServer = async (
  subject: ConnectSubject,
  signal?: AbortSignal,
): Promise<RemoteConnect> => {
  const first = await resolveBearerToken(subject);
  if (!first.ok) return { ok: false, error: first.error, unauthorized: false };
  const attempt = async (token: string | null, oauth: boolean): Promise<RemoteConnect> =>
    connectRemote(
      {
        name: subject.name,
        url: subject.url,
        bearerToken: token,
        bearerKind: oauth ? 'OAuth access token' : 'key',
      },
      signal,
    );
  const connected = await attempt(first.token, first.oauth);
  if (connected.ok || !connected.unauthorized || !first.oauth || first.token === null) {
    return connected;
  }
  const second = await resolveBearerToken(subject, { rejectedToken: first.token });
  if (!second.ok) return { ok: false, error: second.error, unauthorized: false };
  return attempt(second.token, second.oauth);
};
