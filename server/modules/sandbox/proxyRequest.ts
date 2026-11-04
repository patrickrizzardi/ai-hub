/*
 * Reads the head of one request a sandboxed agent sends the egress proxy (sandbox/egress.ts).
 * Pure: it says where the request wants to go, and for plain HTTP the head to send there; whether
 * it may go is policy.ts's call. Two forms are proxy requests, and everything else is refused:
 *  - `CONNECT host:port HTTP/1.1`, for HTTPS (and anything else tunnelled over TLS): the proxy
 *    opens a raw pipe once the destination is allowed;
 *  - an absolute-form request for plain HTTP (`GET http://host[:port]/path HTTP/1.1`): forwarded
 *    as one request on its own upstream connection, its line rewritten to origin form, its Host
 *    header set from the URL (a client's own Host header is dropped, so the upstream sees the host
 *    that was checked), the proxy's own headers dropped and `Connection: close` set. A second
 *    request on the same connection therefore reaches the same upstream as the first or nothing,
 *    and a client opens a new connection for its next host.
 * Refused: a request line that is not three parts with HTTP/1.0 or 1.1, an origin-form request
 * (not a proxy request), an https:// or other non-http URL (HTTPS goes through CONNECT), a URL
 * with userinfo (`user@host`), a port outside 1 to 65535, and a folded or malformed header line.
 */

export type ProxyRequest =
  | { kind: 'connect'; host: string; port: number }
  | { kind: 'forward'; host: string; port: number; head: string }
  | { kind: 'bad'; reason: string };

// The proxy refuses a head longer than this (431) rather than buffer without end.
export const HEAD_MAX_BYTES = 16 * 1024;

const METHOD = /^[A-Z][A-Z-]{0,31}$/;
const VERSION = /^HTTP\/1\.[01]$/;
const PORT = /^[1-9]\d{0,4}$/;
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/;
// headers that belong to the hop between the agent and the proxy, never forwarded
const HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'te',
  'upgrade',
]);

const portOf = (text: string): number | null =>
  PORT.test(text) && Number(text) <= 65535 ? Number(text) : null;

const bad = (reason: string): ProxyRequest => ({ kind: 'bad', reason });

const connectTo = (target: string): ProxyRequest => {
  const colon = target.lastIndexOf(':');
  const port = colon < 0 ? null : portOf(target.slice(colon + 1));
  if (port === null) return bad('CONNECT needs host:port');
  return { kind: 'connect', host: target.slice(0, colon), port };
};

const forwardTo = (
  method: string,
  target: string,
  headers: ReadonlyArray<string>,
): ProxyRequest => {
  if (!/^http:\/\//i.test(target)) {
    return bad(
      /^[a-z][a-z0-9+.-]*:/i.test(target)
        ? 'Only http:// URLs are forwarded; HTTPS goes through CONNECT'
        : 'Not a proxy request: the target must be an absolute http:// URL',
    );
  }
  let url: URL | null = null;
  try {
    url = new URL(target);
  } catch {
    return bad('Not a valid URL');
  }
  if (url.username !== '' || url.password !== '') return bad('A URL with userinfo is refused');
  const port = url.port === '' ? 80 : portOf(url.port);
  if (port === null) return bad('Not a valid port');
  const kept = headers.filter((line) => !HOP_HEADERS.has(line.split(':')[0]?.toLowerCase() ?? ''));
  const head = [
    `${method} ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${url.host}`,
    ...kept,
    'Connection: close',
    '',
    '',
  ].join('\r\n');
  return { kind: 'forward', host: url.hostname, port, head };
};

// The request in `head`: the bytes before the blank line that ends it, as latin1 text.
export const parseProxyRequest = (head: string): ProxyRequest => {
  const [line = '', ...headers] = head.split('\r\n');
  const parts = line.split(' ');
  const [method = '', target = '', version = ''] = parts;
  if (parts.length !== 3 || !METHOD.test(method) || !VERSION.test(version) || target === '') {
    return bad('Not an HTTP/1.1 request line');
  }
  if (!headers.every((header) => HEADER.test(header) && !/[\r\n\0]/.test(header))) {
    return bad('A malformed header line');
  }
  return method === 'CONNECT' ? connectTo(target) : forwardTo(method, target, headers);
};
