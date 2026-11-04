import { describe, expect, test } from 'bun:test';
import {
  canonicalAddress,
  chooseDestination,
  classifyAddress,
  hostRefusal,
  portRefusal,
} from './policy';
import type { AddressClass } from './policy';

// cspell:words CGNAT Teredo

/*
 * The egress proxy's address policy (policy.ts), the one thing between a sandboxed agent and every
 * private listener the hub can reach. High tier (untrusted input, the sandbox's boundary): each
 * range is pinned at its edges, so a prefix off by one bit, a range left out, a wrapped IPv4
 * address judged as IPv6, or a literal-address spelling taken for a name, fails a row.
 */

// the container's own address and its gateway, as egress.ts collects them; a public one on purpose
const LOCAL = new Set(['8.8.4.4', canonicalAddress('2606:4700::1') ?? '']);

describe('classifyAddress', () => {
  // Bug caught: a private, loopback, link-local, CGNAT, reserved or multicast IPv4 address, or one
  // at the edge of its range, judged public (so the agent reaches the hub, the compose services or
  // the metadata address), or a public one just outside a range refused.
  test.each<[string, AddressClass]>([
    ['0.0.0.0', 'unspecified'],
    ['0.255.255.255', 'unspecified'],
    ['1.0.0.0', 'public'],
    ['9.255.255.255', 'public'],
    ['10.0.0.0', 'private'],
    ['10.255.255.255', 'private'],
    ['11.0.0.0', 'public'],
    ['100.63.255.255', 'public'],
    ['100.64.0.0', 'shared'],
    ['100.127.255.255', 'shared'],
    ['100.128.0.0', 'public'],
    ['126.255.255.255', 'public'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.255', 'loopback'],
    ['128.0.0.0', 'public'],
    ['169.253.255.255', 'public'],
    ['169.254.0.0', 'link-local'],
    ['169.254.169.254', 'link-local'],
    ['169.254.255.255', 'link-local'],
    ['169.255.0.0', 'public'],
    ['172.15.255.255', 'public'],
    ['172.16.0.0', 'private'],
    ['172.31.255.255', 'private'],
    ['172.32.0.0', 'public'],
    ['192.0.0.0', 'reserved'],
    ['192.0.0.255', 'reserved'],
    ['192.0.2.1', 'documentation'],
    ['192.0.3.0', 'public'],
    ['192.88.99.1', 'reserved'],
    ['192.167.255.255', 'public'],
    ['192.168.0.0', 'private'],
    ['192.168.255.255', 'private'],
    ['192.169.0.0', 'public'],
    ['198.17.255.255', 'public'],
    ['198.18.0.0', 'reserved'],
    ['198.19.255.255', 'reserved'],
    ['198.20.0.0', 'public'],
    ['192.88.98.255', 'public'],
    ['192.88.99.255', 'reserved'],
    ['192.88.100.0', 'public'],
    ['198.51.99.255', 'public'],
    ['198.51.100.0', 'documentation'],
    ['198.51.100.255', 'documentation'],
    ['198.51.101.0', 'public'],
    ['203.0.112.255', 'public'],
    ['203.0.113.0', 'documentation'],
    ['203.0.113.255', 'documentation'],
    ['203.0.114.0', 'public'],
    ['223.255.255.255', 'public'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.255', 'multicast'],
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'reserved'],
    ['8.8.8.8', 'public'],
    ['8.8.4.4', 'container'],
  ])('%s is %s', (address, expected) => {
    expect(classifyAddress(address, LOCAL)).toBe(expected);
  });

  // Bug caught: IPv6 loopback, unique-local, link-local, multicast, NAT64 or a tunnelling range
  // judged public; an IPv4-mapped or IPv4-compatible address that wraps a private IPv4 address let
  // through because it is spelled as IPv6; a zone-scoped or malformed address taken for an address.
  test.each<[string, AddressClass]>([
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['::FFFF:10.0.0.1', 'private'],
    ['::ffff:169.254.169.254', 'link-local'],
    ['::ffff:8.8.8.8', 'public'],
    ['::ffff:8.8.4.4', 'container'],
    ['::127.0.0.1', 'loopback'],
    ['::192.168.1.1', 'private'],
    ['::2', 'unspecified'],
    ['fbff:ffff::1', 'reserved'],
    ['fc00::1', 'unique-local'],
    ['fdff:ffff::1', 'unique-local'],
    ['fe7f::1', 'reserved'],
    ['fe80::1', 'link-local'],
    ['febf:ffff::1', 'link-local'],
    ['fec0::1', 'reserved'],
    ['ff02::1', 'multicast'],
    ['64:ff9b::a00:1', 'reserved'],
    ['1fff:ffff::1', 'reserved'],
    ['2000::1', 'public'],
    ['2001::1', 'reserved'],
    ['2001:1ff:ffff::1', 'reserved'],
    ['2001:200::1', 'public'],
    ['2001:db8::1', 'documentation'],
    ['2001:db9::1', 'public'],
    ['2002:a00:1::1', 'reserved'],
    ['2003::1', 'public'],
    ['2606:4700:4700::1111', 'public'],
    ['2606:4700::1', 'container'],
    ['3fff::1', 'documentation'],
    ['3fff:1000::1', 'public'],
    ['4000::1', 'reserved'],
    ['fe80::1%eth0', 'invalid'],
    ['1:2:3:4:5:6:7:8:9', 'invalid'],
    ['1::2::3', 'invalid'],
    ['::ffff:300.0.0.1', 'invalid'],
    ['010.0.0.1', 'invalid'],
    ['', 'invalid'],
    ['example.com', 'invalid'],
  ])('%s is %s', (address, expected) => {
    expect(classifyAddress(address, LOCAL)).toBe(expected);
  });
});

describe('hostRefusal', () => {
  // Bug caught: an address in a spelling that is not dotted decimal (decimal, octal, hex, short
  // forms, bracketed or bare IPv6, a trailing dot) taken for a name and handed to a resolver that
  // reads it as 127.0.0.1; a userinfo or port trick passing as a host; a single-label or localhost
  // name allowed; or an ordinary public name refused.
  test.each<[string, string | null]>([
    ['api.anthropic.com', null],
    ['API.Anthropic.COM', null],
    ['registry.npmjs.org.', null],
    ['a-b.example.co.uk', null],
    ['_acme.example.com', null],
    ['127.0.0.1', 'an address, not a host name'],
    ['127.0.0.1.', 'an address, not a host name'],
    ['2130706433', 'an address, not a host name'],
    ['0x7f000001', 'an address, not a host name'],
    ['0x7f.1', 'an address, not a host name'],
    ['0177.0.0.1', 'an address, not a host name'],
    ['127.1', 'an address, not a host name'],
    ['10.0.1', 'an address, not a host name'],
    ['example.0x', 'an address, not a host name'],
    ['::1', 'an address, not a host name'],
    ['[::1]', 'not a host name'],
    ['[::ffff:127.0.0.1]', 'not a host name'],
    ['evil.com@127.0.0.1', 'not a host name'],
    ['example.com:80', 'not a host name'],
    ['exa mple.com', 'not a host name'],
    ['example..com', 'not a host name'],
    ['.example.com', 'not a host name'],
    ['-bad.example.com', 'not a host name'],
    ['example.com..', 'not a host name'],
    [`${'a'.repeat(64)}.com`, 'not a host name'],
    [`${'a'.repeat(63)}.com`, null],
    // 253 characters is the longest name, 254 one too many
    [`${'a.'.repeat(125)}com`, null],
    [`${'a.'.repeat(125)}comx`, 'not a host name'],
    [`${'a.'.repeat(127)}com`, 'not a host name'],
    ['localhost', 'a loopback name'],
    ['localhost.', 'a loopback name'],
    ['hub.localhost', 'a loopback name'],
    ['postgres', 'not a fully qualified host name'],
    ['', 'no host name'],
    ['.', 'no host name'],
  ])('%p', (host, expected) => {
    expect(hostRefusal(host)).toBe(expected);
  });
});

describe('portRefusal', () => {
  // High tier (the sandbox's boundary). Bug caught: a CONNECT or a plain-HTTP request to a port
  // other than the web's let through, which tunnels raw TCP (ssh, SMTP, a database) to any public
  // host; or 443 or 80 refused.
  test.each<[number, boolean]>([
    [443, true],
    [80, true],
    [22, false],
    [25, false],
    [5432, false],
    [8443, false],
    [0, false],
    [65_535, false],
  ])('%p allowed: %p', (port, allowed) => {
    expect(portRefusal(port) === null).toBe(allowed);
  });
});

describe('chooseDestination', () => {
  // Bug caught: a name with one private address among public ones (a rebinding setup) allowed; a
  // name with no address allowed; the verdict naming an address other than one that was checked;
  // an IPv6 address chosen when an IPv4 one was checked too.
  test.each<[string, ReadonlyArray<string>, string]>([
    ['example.com', ['93.184.215.14'], 'allowed 93.184.215.14'],
    [
      'example.com',
      ['2606:2800:21f:cb07:6820:80da:af6b:8b2c', '93.184.215.14'],
      'allowed 93.184.215.14',
    ],
    [
      'example.com',
      ['2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
      'allowed 2606:2800:21f:cb07:6820:80da:af6b:8b2c',
    ],
    [
      'example.com',
      ['93.184.215.14', '10.0.0.5'],
      'it resolves to a private address, not a public one',
    ],
    [
      'example.com',
      ['::1', '93.184.215.14'],
      'it resolves to a loopback address, not a public one',
    ],
    [
      'example.com',
      ['93.184.215.14', '::ffff:192.168.0.1'],
      'it resolves to a private address, not a public one',
    ],
    ['example.com', ['8.8.4.4'], 'it resolves to a container address, not a public one'],
    ['example.com', [], 'the name has no address'],
    ['127.0.0.1', ['127.0.0.1'], 'an address, not a host name'],
    ['8.8.8.8', ['8.8.8.8'], 'an address, not a host name'],
  ])('%s at %p', (host, addresses, expected) => {
    const verdict = chooseDestination(host, addresses, LOCAL);
    expect(verdict.allowed ? `allowed ${verdict.address}` : verdict.reason).toBe(expected);
  });
});
