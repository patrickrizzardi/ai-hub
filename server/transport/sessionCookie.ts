import type { CookieOptions } from 'yinzerflow';

/*
 * The hub_session cookie: the sign-in session's token (modules/auth/sessions.ts).
 *
 *  - HttpOnly: no script on any page reads it.
 *  - SameSite=Strict: a page on another site cannot make the browser send it.
 *  - Path=/ and host-only: no Domain attribute, so the browser sends it to the exact host that set
 *    it and to no name under it. The editors live on hosts under another base
 *    (EDITOR_PUBLIC_ORIGIN, docs/editor.md), and a cookie with a Domain covering them would be
 *    readable by every project's editor page; an editor signs in with a cookie of its own host
 *    (modules/editor/signIn.ts).
 *  - Max-Age: the seconds the session has left, so the browser forgets it when the server stops
 *    honouring it: SESSION_TTL_SECONDS at sign-in, and on each renewal (transport/hooks/auth.ts)
 *    the session's new end, which the cookie is set again with.
 *  - Secure: set unless the request's Host is a loopback name (localhost, a name under .localhost,
 *    127.0.0.1, [::1]). Behind a TLS proxy the Host is the public name, so the flag is on there
 *    without any setting, and it stays off for the plain-http stack on this machine, since some
 *    browsers (Safari) refuse a Secure cookie that arrives over http, even from localhost. A
 *    request with no Host gets it too.
 */

export const SESSION_COOKIE = 'hub_session';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// The host name in a Host header, without its port, lowercased: '[::1]:3200' is '[::1]'.
const hostName = (host: string): string => {
  const lowered = host.trim().toLowerCase();
  if (lowered.startsWith('[')) return lowered.slice(0, lowered.indexOf(']') + 1);
  return lowered.split(':')[0] ?? '';
};

export const isLoopbackHost = (host: string | undefined): boolean => {
  if (host === undefined) return false;
  const name = hostName(host);
  return LOOPBACK_HOSTS.has(name) || name.endsWith('.localhost');
};

// maxAgeSeconds: what the session has left (modules/auth/sessions.ts)
export const sessionCookieOptions = (
  host: string | undefined,
  maxAgeSeconds: number,
): CookieOptions => ({
  httpOnly: true,
  sameSite: 'strict',
  path: '/',
  maxAge: maxAgeSeconds,
  secure: !isLoopbackHost(host),
});

// The same cookie, emptied and expired: a browser deletes it on receipt.
export const clearedCookieOptions = (host: string | undefined): CookieOptions =>
  sessionCookieOptions(host, 0);

/*
 * The hub_session value in a Cookie header, or null, read from the raw header. With more than one
 * hub_session in the header, the first counts, which is the one the browser sent first: the one
 * with the longest path.
 */
export const sessionTokenOf = (cookieHeader: string | undefined): string | null => {
  if (cookieHeader === undefined) return null;
  for (const pair of cookieHeader.split(';')) {
    const at = pair.indexOf('=');
    if (at !== -1 && pair.slice(0, at).trim() === SESSION_COOKIE) {
      return pair.slice(at + 1).trim();
    }
  }
  return null;
};
