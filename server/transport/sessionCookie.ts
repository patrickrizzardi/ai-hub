import type { CookieOptions } from 'yinzerflow';

/*
 * The session cookie: the sign-in session's token (modules/auth/sessions.ts).
 *
 *  - Its name depends on the request's Host. On a loopback name (localhost, a name under
 *    .localhost, 127.0.0.1, [::1]) it is `hub_session`; on any other name, which is the hub behind
 *    its TLS proxy (docs/lan.md), it is `__Host-hub_session`, and only that name is read there. A
 *    browser accepts a `__Host-` cookie only from https, with Secure, Path=/ and no Domain, so no
 *    other host can plant one. The editors share the hub's registrable domain on the LAN
 *    (`*.edit.redact.digital` beside `hub.redact.digital`), and a page there can set
 *    `hub_session; Domain=redact.digital`, which the browser sends to the hub too: read on that
 *    host, it would sign the browser in as whoever's token it holds (the planter's own account) or
 *    sign the owner out. Loopback keeps the plain name because `__Host-` needs Secure, and the
 *    plain-http stack on this machine cannot have it.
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
 *  - Secure: set unless the Host is a loopback name. Behind a TLS proxy the Host is the public
 *    name, so the flag is on there without any setting, and it stays off for the plain-http stack
 *    on this machine, since some browsers (Safari) refuse a Secure cookie that arrives over http,
 *    even from localhost. A request with no Host gets the non-loopback name and the flag.
 */

const LOOPBACK_COOKIE = 'hub_session';
const HTTPS_COOKIE = '__Host-hub_session';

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

// The session cookie's name for a request with this Host.
export const sessionCookieName = (host: string | undefined): string =>
  isLoopbackHost(host) ? LOOPBACK_COOKIE : HTTPS_COOKIE;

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
 * The session token in a Cookie header, or null: the value of the one name this Host reads
 * (sessionCookieName), from the raw header. Any cookie of the other name is ignored. With more than
 * one of the name in the header, the first counts, which is the one the browser sent first: the one
 * with the longest path.
 */
export const sessionTokenOf = (
  cookieHeader: string | undefined,
  host: string | undefined,
): string | null => {
  if (cookieHeader === undefined) return null;
  const name = sessionCookieName(host);
  for (const pair of cookieHeader.split(';')) {
    const at = pair.indexOf('=');
    if (at !== -1 && pair.slice(0, at).trim() === name) {
      return pair.slice(at + 1).trim();
    }
  }
  return null;
};
