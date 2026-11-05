import { isIP } from 'node:net';

// cspell:words CGNAT ORCHID Teredo hextet hextets

/*
 * Where a sandboxed agent's traffic may go through the egress proxy (sandbox/egress.ts), decided
 * here and nowhere else. Pure: the proxy resolves the name itself and hands this module the name
 * and every address it got back, plus the container's own addresses and gateways, and connects
 * only to the address the verdict names. Nothing re-resolves after the check, so a name that
 * answers differently the next time (DNS rebinding, a CNAME swapped mid-flight) gains nothing.
 *
 * The name must be a host name, never an address in any spelling: no dotted, decimal, octal, hex
 * or short-form IPv4 (a name whose last label is a number is one, as browsers and inet_aton read
 * it), no IPv6 in or out of brackets, nothing with a port, userinfo or any character a host name
 * cannot hold, no single-label name (no public host has one, and the resolver's search domains
 * could turn one into a private name), and no localhost name. A trailing dot is allowed and
 * ignored.
 *
 * Only the web's ports are reachable (EGRESS_PORTS: 443 and 80), for CONNECT and plain HTTP alike:
 * both end as a raw pipe once the upstream answers, so any other port would carry ssh, SMTP or a
 * database's protocol as easily as HTTP.
 *
 * Every resolved address must be public, or the request is refused: one private address among
 * several public ones refuses it, and so does a name that resolves to nothing. Refused:
 *  - IPv4: 0/8 (this network, the unspecified address), 10/8, 172.16/12, 192.168/16 (private),
 *    100.64/10 (CGNAT shared space), 127/8 (loopback), 169.254/16 (link-local, the cloud metadata
 *    address), 192.0.0/24 (protocol assignments), 192.0.2/24, 198.51.100/24 and 203.0.113/24
 *    (documentation), 192.88.99/24 (the old 6to4 relay anycast), 198.18/15 (benchmarking),
 *    224/4 (multicast), 240/4 (reserved, the broadcast address included);
 *  - IPv6: everything outside global unicast 2000::/3 (the unspecified ::, loopback ::1,
 *    unique-local fc00::/7, link-local fe80::/10, multicast ff00::/8, NAT64 64:ff9b::/96), and
 *    inside it 2001::/23 (Teredo, benchmarking, ORCHID), 2001:db8::/32 and 3fff::/20
 *    (documentation) and 2002::/16 (6to4, which wraps any IPv4 address); an IPv4-mapped
 *    (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d) address is judged as the IPv4 address it
 *    wraps; an address with a zone (%eth0) is refused;
 *  - any address of the container itself or of its gateways, even a public one, since a gateway
 *    is the host (reported as 'container' only when no range above already refuses it);
 *  - anything that does not parse as a canonical address.
 */

export type AddressClass =
  | 'public'
  | 'unspecified'
  | 'private'
  | 'shared'
  | 'loopback'
  | 'link-local'
  | 'unique-local'
  | 'multicast'
  | 'documentation'
  | 'reserved'
  | 'container'
  | 'invalid';

export type Verdict = { allowed: true; address: string } | { allowed: false; reason: string };

// [first address as a number, prefix length, class]
const V4_RANGES: ReadonlyArray<readonly [string, number, AddressClass]> = [
  ['0.0.0.0', 8, 'unspecified'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'shared'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'reserved'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, 'reserved'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'reserved'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved'],
];

const OCTET = /^(?:0|[1-9]\d{0,2})$/;

// A dotted-decimal IPv4 address as a number, or null for anything else (leading zeros included).
const parseV4 = (text: string): number | null => {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => OCTET.test(part) && Number(part) <= 255)) {
    return null;
  }
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
};

const inV4 = (ip: number, base: number, bits: number): boolean =>
  Math.floor(ip / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits));

const HEXTET = /^[0-9a-f]{1,4}$/;

// The eight 16-bit groups of an IPv6 address (an IPv4 tail is two of them), or null.
const parseV6 = (text: string): Array<number> | null => {
  const lower = text.toLowerCase();
  if (lower.includes('%')) return null;
  const halves = lower.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (half: string): Array<number> | null => {
    if (half === '') return [];
    const parts = half.split(':');
    const last = parts.at(-1) ?? '';
    const tail = last.includes('.') ? parseV4(last) : null;
    if (last.includes('.') && tail === null) return null;
    const hex = tail === null ? parts : parts.slice(0, -1);
    if (!hex.every((part) => HEXTET.test(part))) return null;
    const groups = hex.map((part) => Number.parseInt(part, 16));
    return tail === null ? groups : [...groups, Math.floor(tail / 65536), tail % 65536];
  };
  const head = groupsOf(halves[0] ?? '');
  const rest = halves.length === 2 ? groupsOf(halves[1] ?? '') : [];
  if (head === null || rest === null) return null;
  // an IPv4 tail is allowed only at the very end
  if (halves.length === 2 && (halves[0] ?? '').includes('.')) return null;
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return [...head, ...Array.from({ length: missing }, () => 0), ...rest];
};

// The one spelling an address is compared in: dotted decimal, or eight full lowercase groups.
export const canonicalAddress = (text: string): string | null => {
  const v4 = parseV4(text);
  if (v4 !== null) return text;
  const v6 = parseV6(text);
  return v6 === null ? null : v6.map((group) => group.toString(16)).join(':');
};

const classifyV4 = (text: string, local: ReadonlySet<string>): AddressClass => {
  const ip = parseV4(text);
  if (ip === null) return 'invalid';
  for (const [base, bits, kind] of V4_RANGES) {
    if (inV4(ip, parseV4(base) ?? 0, bits)) return kind;
  }
  return local.has(text) ? 'container' : 'public';
};

const v4Of = (high: number, low: number): string =>
  [Math.floor(high / 256), high % 256, Math.floor(low / 256), low % 256].join('.');

// The class of an address outside the IPv4-wrapping ranges, by its first two groups.
const classifyUnicast = (g0: number, g1: number): AddressClass => {
  if (g0 >= 0xfc00 && g0 <= 0xfdff) return 'unique-local';
  if (g0 >= 0xfe80 && g0 <= 0xfebf) return 'link-local';
  if (g0 >= 0xff00) return 'multicast';
  // outside global unicast 2000::/3: NAT64, the old site-local range and everything unassigned
  if (g0 < 0x2000 || g0 > 0x3fff) return 'reserved';
  if ((g0 === 0x2001 && g1 === 0xdb8) || (g0 === 0x3fff && g1 < 0x1000)) return 'documentation';
  if ((g0 === 0x2001 && g1 < 0x200) || g0 === 0x2002) return 'reserved';
  return 'public';
};

const classifyV6 = (groups: ReadonlyArray<number>, local: ReadonlySet<string>): AddressClass => {
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0, g7 = 0] = groups;
  const zerosBefore = (n: number): boolean => groups.slice(0, n).every((group) => group === 0);
  if (zerosBefore(8)) return 'unspecified';
  if (zerosBefore(7) && g7 === 1) return 'loopback';
  // IPv4-mapped ::ffff:a.b.c.d, and IPv4-compatible ::a.b.c.d: judged as the address they wrap
  if (zerosBefore(5) && g5 === 0xffff) return classifyV4(v4Of(g6, g7), local);
  if (zerosBefore(6)) return classifyV4(v4Of(g6, g7), local);
  const kind = classifyUnicast(g0, g1);
  return kind === 'public' && local.has(groups.map((group) => group.toString(16)).join(':'))
    ? 'container'
    : kind;
};

/*
 * The class of one resolved address. local holds the container's own addresses and its gateways
 * in canonicalAddress form.
 */
export const classifyAddress = (address: string, local: ReadonlySet<string>): AddressClass => {
  if (isIP(address) === 4) return classifyV4(address, local);
  const groups = parseV6(address);
  return groups === null ? 'invalid' : classifyV6(groups, local);
};

// The ports a request may go to on a public host: HTTPS and HTTP, and nothing else.
export const EGRESS_PORTS: ReadonlySet<number> = new Set([443, 80]);

// Why a port is refused, or null when a request may go to it.
export const portRefusal = (port: number): string | null =>
  EGRESS_PORTS.has(port) ? null : `port ${port} is not one of ${[...EGRESS_PORTS].join(', ')}`;

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
// a last label browsers and inet_aton read as a number: decimal, octal (leading 0) or 0x hex
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/;

// Why a host is not a name the proxy will resolve, or null when it is one.
export const hostRefusal = (host: string): string | null => {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (name === '') return 'no host name';
  if (isIP(name) !== 0) return 'an address, not a host name';
  if (name.length > 253) return 'not a host name';
  const labels = name.split('.');
  if (!labels.every((label) => LABEL.test(label))) return 'not a host name';
  if (NUMERIC_LABEL.test(labels.at(-1) ?? '')) return 'an address, not a host name';
  if (labels.at(-1) === 'localhost') return 'a loopback name';
  if (labels.length < 2) return 'not a fully qualified host name';
  return null;
};

/*
 * The verdict on a request to `host`, which resolved to `addresses`: the address to connect to,
 * when the name is one and every address is public, else why not. An IPv4 address is preferred,
 * since the hub's network may have no IPv6 route.
 */
export const chooseDestination = (
  host: string,
  addresses: ReadonlyArray<string>,
  local: ReadonlySet<string>,
): Verdict => {
  const refusal = hostRefusal(host);
  if (refusal !== null) return { allowed: false, reason: refusal };
  if (addresses.length === 0) return { allowed: false, reason: 'the name has no address' };
  for (const address of addresses) {
    const kind = classifyAddress(address, local);
    if (kind !== 'public') {
      return { allowed: false, reason: `it resolves to a ${kind} address, not a public one` };
    }
  }
  const address = addresses.find((each) => isIP(each) === 4) ?? addresses[0] ?? '';
  return { allowed: true, address };
};
