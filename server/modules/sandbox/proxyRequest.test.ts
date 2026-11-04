import { describe, expect, test } from 'bun:test';
import { parseProxyRequest } from './proxyRequest';
import type { ProxyRequest } from './proxyRequest';

/*
 * The egress proxy's request parser (proxyRequest.ts), which reads what a sandboxed agent sends.
 * High tier (a parser of untrusted input on the sandbox's boundary): the target it reports is the
 * one the policy checks and the proxy dials, so a parse that reports one host while the forwarded
 * head names another, or that accepts a form the proxy cannot judge, is a hole.
 */

const head = (...lines: Array<string>): string => lines.join('\r\n');

describe('parseProxyRequest', () => {
  // Bug caught: a CONNECT target read with the wrong host or port, a port of 0 or past 65535
  // accepted, or a malformed authority taken for one.
  test.each<[string, ProxyRequest]>([
    [
      'CONNECT api.anthropic.com:443 HTTP/1.1',
      { kind: 'connect', host: 'api.anthropic.com', port: 443 },
    ],
    ['CONNECT example.com:65535 HTTP/1.0', { kind: 'connect', host: 'example.com', port: 65535 }],
    ['CONNECT [::1]:443 HTTP/1.1', { kind: 'connect', host: '[::1]', port: 443 }],
    [
      'CONNECT user@example.com:443 HTTP/1.1',
      { kind: 'connect', host: 'user@example.com', port: 443 },
    ],
    ['CONNECT example.com HTTP/1.1', { kind: 'bad', reason: 'CONNECT needs host:port' }],
    ['CONNECT example.com:0 HTTP/1.1', { kind: 'bad', reason: 'CONNECT needs host:port' }],
    ['CONNECT example.com:65536 HTTP/1.1', { kind: 'bad', reason: 'CONNECT needs host:port' }],
    ['CONNECT example.com:+443 HTTP/1.1', { kind: 'bad', reason: 'CONNECT needs host:port' }],
    ['CONNECT example.com:443/x HTTP/1.1', { kind: 'bad', reason: 'CONNECT needs host:port' }],
  ])('%s', (line, expected) => {
    expect(parseProxyRequest(head(line, 'Host: whatever'))).toEqual(expected);
  });

  // Bug caught: a plain HTTP request forwarded with the client's own Host header (so the upstream
  // serves a host that was never checked), with the proxy's hop headers or keep-alive (so a
  // second request on the connection reaches a host nobody checked), or with userinfo, a
  // non-http scheme or an origin-form target accepted.
  test('an absolute-form request is rewritten to origin form for the checked host', () => {
    expect(
      parseProxyRequest(
        head(
          'POST http://example.com/a/b?c=1 HTTP/1.1',
          'Host: 127.0.0.1:3200',
          'Proxy-Authorization: Basic x',
          'Proxy-Connection: keep-alive',
          'Connection: keep-alive',
          'Content-Length: 2',
          'Accept: */*',
        ),
      ),
    ).toEqual({
      kind: 'forward',
      host: 'example.com',
      port: 80,
      head: head(
        'POST /a/b?c=1 HTTP/1.1',
        'Host: example.com',
        'Content-Length: 2',
        'Accept: */*',
        'Connection: close',
        '',
        '',
      ),
    });
  });

  test.each<[string, ProxyRequest | string]>([
    [
      'GET http://example.com:8080 HTTP/1.1',
      'example.com 8080 GET / HTTP/1.1|Host: example.com:8080',
    ],
    // the URL parser turns these spellings into the dotted address, which the policy then refuses
    ['GET http://0x7f.1/ HTTP/1.1', '127.0.0.1 80 GET / HTTP/1.1|Host: 127.0.0.1'],
    ['GET http://2130706433/ HTTP/1.1', '127.0.0.1 80 GET / HTTP/1.1|Host: 127.0.0.1'],
    ['GET http://[::1]:80/ HTTP/1.1', '[::1] 80 GET / HTTP/1.1|Host: [::1]'],
    [
      'GET http://user:pw@example.com/ HTTP/1.1',
      { kind: 'bad', reason: 'A URL with userinfo is refused' },
    ],
    [
      'GET http://evil.com@127.0.0.1/ HTTP/1.1',
      { kind: 'bad', reason: 'A URL with userinfo is refused' },
    ],
    ['GET http://example.com:0/ HTTP/1.1', { kind: 'bad', reason: 'Not a valid port' }],
    ['GET http://example.com:99999/ HTTP/1.1', { kind: 'bad', reason: 'Not a valid URL' }],
    [
      'GET https://example.com/ HTTP/1.1',
      { kind: 'bad', reason: 'Only http:// URLs are forwarded; HTTPS goes through CONNECT' },
    ],
    [
      'GET ftp://example.com/ HTTP/1.1',
      { kind: 'bad', reason: 'Only http:// URLs are forwarded; HTTPS goes through CONNECT' },
    ],
    [
      'GET / HTTP/1.1',
      { kind: 'bad', reason: 'Not a proxy request: the target must be an absolute http:// URL' },
    ],
    ['GET http://example.com/ HTTP/2', { kind: 'bad', reason: 'Not an HTTP/1.1 request line' }],
    ['get http://example.com/ HTTP/1.1', { kind: 'bad', reason: 'Not an HTTP/1.1 request line' }],
    ['GET  http://example.com/ HTTP/1.1', { kind: 'bad', reason: 'Not an HTTP/1.1 request line' }],
    ['GET http://example.com/', { kind: 'bad', reason: 'Not an HTTP/1.1 request line' }],
  ])('%s', (line, expected) => {
    const parsed = parseProxyRequest(head(line, 'Host: whatever'));
    if (typeof expected !== 'string') {
      expect(parsed).toEqual(expected);
      return;
    }
    const lines = parsed.kind === 'forward' ? parsed.head.split('\r\n').slice(0, 2).join('|') : '';
    expect(parsed.kind === 'forward' ? `${parsed.host} ${parsed.port} ${lines}` : parsed).toBe(
      expected,
    );
  });

  // Bug caught: a folded or malformed header line passed on, which an upstream may read as a
  // second request or header (request smuggling through the proxy); a `Host :` with a space before
  // its colon, which an upstream may take for Host though the proxy's hop-header filter does not,
  // forwarded beside the checked one.
  test.each([
    ['folded', head('GET http://example.com/ HTTP/1.1', 'X-A: 1', ' continued')],
    ['no colon', head('GET http://example.com/ HTTP/1.1', 'Not a header')],
    ['bare line feed', head('GET http://example.com/ HTTP/1.1', 'X-A: 1\nHost: 127.0.0.1')],
    ['empty name', head('CONNECT example.com:443 HTTP/1.1', ': x')],
    ['spaced', head('GET http://example.com/ HTTP/1.1', 'Host : 127.0.0.1')],
  ])('a %s header is refused', (_, text) => {
    expect(parseProxyRequest(text)).toEqual({ kind: 'bad', reason: 'A malformed header line' });
  });
});
