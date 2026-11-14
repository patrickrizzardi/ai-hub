import { networkInterfaces } from 'node:os';
import { lookup as resolveAll } from 'node:dns/promises';
import { isHubAdmin } from './hubAdmin';

/*
 * The address policy for server access: the one gate between a user-supplied host and a connection.
 * Users add their own SSH servers, and no user except the hub admin may point one at an address
 * inside the hub's network, so the hub cannot be used to reach its own loopback, its private
 * network or the cloud metadata service.
 *
 * vetAddress resolves the host (A and AAAA) and refuses the whole host when ANY answer is blocked,
 * so a name that also resolves to a private address cannot be used. It returns ONE vetted IP, and
 * the connector must connect to that IP and never resolve the host again: a second lookup could
 * answer differently (DNS rebinding). The check at connect time is the one that counts; the check
 * when a server is saved is early feedback only.
 *
 * Blocked, for every user but the hub admin:
 * - IPv4: 0/8, 10/8, 100.64/10 (shared / CGNAT), 127/8, 169.254/16 (link-local, incl. the metadata
 *   address 169.254.169.254), 172.16/12, 192.0.0/24, 192.168/16, 198.18/15, 224/4 (multicast), 240/4
 *   (reserved, incl. the broadcast address).
 * - IPv6: ::/96 (:: and ::1, and the deprecated IPv4-compatible forms), fc00::/7, fe80::/10,
 *   fec0::/10 (deprecated site-local), ff00::/8 (multicast), 64:ff9b:1::/48 (private-use NAT64).
 * - IPv4 inside IPv6: ::ffff:a.b.c.d (mapped), ::ffff:0:a.b.c.d (translated, RFC 6145),
 *   64:ff9b::a.b.c.d (NAT64) and 2002:ab:cd::/48 (6to4) are judged by the IPv4 address they carry,
 *   so `::ffff:127.0.0.1` is as blocked as 127.0.0.1.
 * - The hub's own addresses: every address on its network interfaces, plus HUB_SELF_ADDRESSES (see
 *   parseSelfAddresses): its IP literals and every answer for its hostnames, by the same
 *   IPv4-inside-IPv6 rule. The hostnames are looked up afresh at every connect check (never cached,
 *   never at start), because a home connection's public IP changes. A listed hostname that cannot be
 *   resolved, resolves to nothing or answers with a non-IP makes the check 'unreachable' for every
 *   user but the hub admin: the hub's own address list could not be checked, so nothing passes.
 * - The hub's own subnets: the `cidr` of every non-loopback network interface, IPv4 and IPv6, by the
 *   same IPv4-inside-IPv6 rule. In a cloud VPC or on a public subnet the hub's neighbours are
 *   firewalled from the internet but not from the hub, so a user must not reach them through it.
 *
 * Zero-trust overlays (Tailscale, Headscale, NetBird) use 100.64/10, so they are blocked here too.
 * A future overlay adapter applies this policy to the direct destination, not the overlay address.
 *
 * Nothing here throws: a refusal is a value (PolicyResult), and a lookup failure is 'unreachable'.
 */

export const HUB_SELF_ADDRESSES_ENV = 'HUB_SELF_ADDRESSES';

export type PolicyResult<TValue, TError> =
  { ok: true; value: TValue } | { ok: false; error: TError };

export type AddressRefusal =
  { kind: 'blockedAddress'; address: string } | { kind: 'unreachable'; detail: string };

export interface InvalidSelfAddresses {
  kind: 'invalidSelfAddresses';
  detail: string;
}

// The things the policy reads from outside, injectable so a test needs neither network nor DNS.
export interface AddressPolicyDependencies {
  // Every A and AAAA answer for a host, in the resolver's preference order; `detail` says why not.
  // It looks up the user's host and the hostnames listed in HUB_SELF_ADDRESSES alike.
  resolve: (host: string) => Promise<PolicyResult<ReadonlyArray<string>, string>>;
  // The hub's own addresses as text: IP literals, and the hostnames of HUB_SELF_ADDRESSES, which
  // vetAddress resolves through `resolve` at each check
  selfAddresses: () => PolicyResult<ReadonlyArray<string>, string>;
  // The subnets of the hub's non-loopback interfaces, in CIDR text ("10.1.2.3/24")
  selfSubnets: () => PolicyResult<ReadonlyArray<string>, string>;
}

type IpFamily = 4 | 6;

interface ParsedIp {
  family: IpFamily;
  // the address as one unsigned integer: 32 bits for IPv4, 128 for IPv6
  value: bigint;
}

interface Cidr {
  family: IpFamily;
  // the leading `prefixLength` bits of the address, as an integer
  prefix: bigint;
  prefixLength: number;
}

const BITS: Record<IpFamily, number> = { 4: 32, 6: 128 };
const HEXTET_VALUES = 65_536n;
const IPV4_MAX_OCTET = 255;
const IPV4_OCTET_VALUES = 256n;
const IPV6_HEXTETS = 8;
const MAX_HOST_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;
// An RFC 1123 label: letters, digits and inner hyphens
const HOSTNAME_LABEL = /^[0-9a-z](?:[0-9a-z-]*[0-9a-z])?$/i;
const ALL_DIGITS = /^[0-9]+$/;
const DOTTED_QUAD = /^[0-9]{1,3}(?:\.[0-9]{1,3}){3}$/;
const HEXTET = /^[0-9a-f]{1,4}$/i;
// A Linux interface name (at most 15 characters, the kernel's limit) or index, in a safe character set
const ZONE_ID = /^[0-9A-Za-z._-]{1,15}$/;

// The integer 2^bits, the divisor that drops a number's low `bits` bits (the lint bans `>>`).
const powerOfTwo = (bits: number): bigint => 2n ** BigInt(bits);

const parseIpv4 = (text: string): bigint | null => {
  if (!DOTTED_QUAD.test(text)) return null;
  let value = 0n;
  for (const part of text.split('.')) {
    // "01" is refused: some resolvers read a leading zero as octal, so the meaning is ambiguous
    if (part.length > 1 && part.startsWith('0')) return null;
    const octet = Number(part);
    if (octet > IPV4_MAX_OCTET) return null;
    value = value * IPV4_OCTET_VALUES + BigInt(octet);
  }
  return value;
};

// The hextets of one side of a "::", with a trailing dotted quad counting as two hextets.
const hextetsOf = (side: string): Array<bigint> | null => {
  if (side === '') return [];
  const groups = side.split(':');
  const hextets: Array<bigint> = [];
  for (const [index, group] of groups.entries()) {
    const isLast = index === groups.length - 1;
    if (isLast && group.includes('.')) {
      const quad = parseIpv4(group);
      if (quad === null) return null;
      hextets.push(quad / HEXTET_VALUES, quad % HEXTET_VALUES);
    } else if (HEXTET.test(group)) {
      hextets.push(BigInt(`0x${group}`));
    } else {
      return null;
    }
  }
  return hextets;
};

const parseIpv6 = (text: string): bigint | null => {
  const sides = text.split('::');
  if (sides.length > 2) return null;
  const [head = '', tail] = sides;
  const headHextets = hextetsOf(head);
  const tailHextets = tail === undefined ? [] : hextetsOf(tail);
  if (headHextets === null || tailHextets === null) return null;
  // A dotted quad is only valid at the very end of the address
  if (tail !== undefined && head.includes('.')) return null;
  const present = headHextets.length + tailHextets.length;
  const hasGap = tail !== undefined;
  // "::" stands for at least one group of zeros
  if (hasGap ? present >= IPV6_HEXTETS : present !== IPV6_HEXTETS) return null;
  const zeros = Array.from({ length: IPV6_HEXTETS - present }, () => 0n);
  return [...headHextets, ...zeros, ...tailHextets].reduce(
    (value, hextet) => value * HEXTET_VALUES + hextet,
    0n,
  );
};

/*
 * An IP literal as an integer, or null when `text` is not one. A zone id on an IPv6 literal
 * ("fe80::1%eth0") does not change the address it is judged as: it names an interface. It must be
 * an interface name or index (ZONE_ID), because vetAddress hands a literal host to the connector as
 * written, so a free-form suffix ("::1%$(id)") would ride along inside the "vetted" IP.
 * O(length) time, O(1) memory.
 */
export const parseIp = (text: string): ParsedIp | null => {
  if (text.includes(':')) {
    const [address = '', zone, ...extra] = text.split('%');
    if (extra.length > 0 || (zone !== undefined && !ZONE_ID.test(zone))) return null;
    const value = parseIpv6(address);
    return value === null ? null : { family: 6, value };
  }
  const value = parseIpv4(text);
  return value === null ? null : { family: 4, value };
};

/*
 * Whether `text` is a hostname: dot-separated RFC 1123 labels (1 to 63 letters, digits and inner
 * hyphens), at most 253 characters in all, with no scheme, port, path or trailing dot. The last
 * label is not all digits (RFC 3696), so a malformed IPv4 such as "999.1.1.1" is no hostname.
 * O(length) time and memory.
 */
const isHostname = (text: string): boolean => {
  if (text.length > MAX_HOST_LENGTH) return false;
  const labels = text.split('.');
  if (ALL_DIGITS.test(labels.at(-1) ?? '')) return false;
  return labels.every((label) => label.length <= MAX_LABEL_LENGTH && HOSTNAME_LABEL.test(label));
};

const PREFIX_LENGTH = /^[0-9]{1,3}$/;

// A CIDR as a range, or null when it is not an IP literal, a "/" and a prefix length that fits the family.
const parseSubnet = (text: string): Cidr | null => {
  const parts = text.split('/');
  if (parts.length !== 2) return null;
  const [address = '', length = ''] = parts;
  const parsed = parseIp(address);
  if (parsed === null || !PREFIX_LENGTH.test(length)) return null;
  const prefixLength = Number(length);
  if (prefixLength > BITS[parsed.family]) return null;
  return {
    family: parsed.family,
    prefix: parsed.value / powerOfTwo(BITS[parsed.family] - prefixLength),
    prefixLength,
  };
};

const parseCidr = (text: string): Cidr => {
  const range = parseSubnet(text);
  if (range === null) throw new Error(`Address policy table holds a bad address: ${text}`);
  return range;
};

const BLOCKED_RANGES: ReadonlyArray<Cidr> = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '::/96',
  'fc00::/7',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
  '64:ff9b:1::/48',
].map(parseCidr);

const MAPPED_RANGE = parseCidr('::ffff:0:0/96');
// A stateless translator (RFC 6145) on the hub's path turns these into the IPv4 they carry
const TRANSLATED_RANGE = parseCidr('::ffff:0:0:0/96');
const NAT64_RANGE = parseCidr('64:ff9b::/96');
const SIX_TO_FOUR_RANGE = parseCidr('2002::/16');
const IPV4_BITS = 32;
const SIX_TO_FOUR_SHIFT = 128 - 16 - IPV4_BITS;

const inRange = ({ family, value }: ParsedIp, range: Cidr): boolean =>
  family === range.family && value / powerOfTwo(BITS[family] - range.prefixLength) === range.prefix;

const ipv4Of = (value: bigint): ParsedIp => ({ family: 4, value });

// The IPv4 address an IPv6 address carries (mapped, translated, NAT64, 6to4), or null when none.
const embeddedIpv4 = (ip: ParsedIp): ParsedIp | null => {
  if (ip.family === 4) return null;
  const lowest = ip.value % powerOfTwo(IPV4_BITS);
  const carriesLowest = [MAPPED_RANGE, TRANSLATED_RANGE, NAT64_RANGE].some((range) =>
    inRange(ip, range),
  );
  if (carriesLowest) return ipv4Of(lowest);
  if (inRange(ip, SIX_TO_FOUR_RANGE)) {
    return ipv4Of((ip.value / powerOfTwo(SIX_TO_FOUR_SHIFT)) % powerOfTwo(IPV4_BITS));
  }
  return null;
};

// The address itself and the IPv4 address it carries, which are each judged on their own.
const judgedForms = (ip: ParsedIp): Array<ParsedIp> => {
  const embedded = embeddedIpv4(ip);
  return embedded === null ? [ip] : [ip, embedded];
};

const keyOf = ({ family, value }: ParsedIp): string => `${family}:${value}`;

/*
 * Whether `address` (an IP literal) is blocked: inside a blocked range, one of the hub's own
 * addresses (`selfKeys`, from selfKeysOf) or inside one of its own subnets (`selfSubnets`, from
 * selfSubnetsOf), in either its own form or the IPv4 form it carries.
 * A malformed address is blocked: it is never a safe one. O(ranges + subnets) time, O(1) memory.
 */
const isBlocked = (
  address: string,
  selfKeys: ReadonlySet<string>,
  selfSubnets: ReadonlyArray<Cidr>,
): boolean => {
  const parsed = parseIp(address);
  if (parsed === null) return true;
  return judgedForms(parsed).some(
    (form) =>
      selfKeys.has(keyOf(form)) ||
      BLOCKED_RANGES.some((range) => inRange(form, range)) ||
      selfSubnets.some((subnet) => inRange(form, subnet)),
  );
};

/*
 * The hub's own addresses as lookup keys, each also by the IPv4 form it carries. An entry that is
 * not an IP literal is an error, never skipped: a skipped entry would leave that address open.
 * (Hostnames are resolved into literals before this.) O(addresses) time and memory.
 */
const selfKeysOf = (addresses: ReadonlyArray<string>): PolicyResult<Set<string>, string> => {
  const keys = new Set<string>();
  for (const address of addresses) {
    const parsed = parseIp(address);
    if (parsed === null) return { ok: false, error: `"${address}" is not an IP address` };
    for (const form of judgedForms(parsed)) keys.add(keyOf(form));
  }
  return { ok: true, value: keys };
};

/*
 * The hub's own subnets as ranges. An entry that is not a CIDR is an error, never skipped: a skipped
 * subnet would leave the hub's neighbours open. O(subnets) time and memory.
 */
const selfSubnetsOf = (subnets: ReadonlyArray<string>): PolicyResult<Array<Cidr>, string> => {
  const ranges: Array<Cidr> = [];
  for (const subnet of subnets) {
    const range = parseSubnet(subnet);
    if (range === null) return { ok: false, error: `"${subnet}" is not a CIDR subnet` };
    ranges.push(range);
  }
  return { ok: true, value: ranges };
};

/*
 * HUB_SELF_ADDRESSES: a comma-separated list of the hub's own addresses that are not on its network
 * interfaces, such as the public address a NAT or a load balancer gives it. Each entry is an IP
 * literal (IPv4 or IPv6) or a hostname (isHostname). Unset or empty means none. An entry that is
 * neither, or an empty one (a stray or trailing comma), is refused by name, so a typo cannot quietly
 * leave the hub's own address open. A hostname is not looked up here, so the hub starts whether or
 * not DNS answers; vetAddress looks it up at each check. O(length) time and memory.
 */
export const parseSelfAddresses = (
  raw: string | undefined,
): PolicyResult<ReadonlyArray<string>, InvalidSelfAddresses> => {
  if (raw === undefined || raw.trim() === '') return { ok: true, value: [] };
  const entries = raw.split(',').map((entry) => entry.trim());
  for (const [index, entry] of entries.entries()) {
    if (entry === '') {
      return {
        ok: false,
        error: {
          kind: 'invalidSelfAddresses',
          detail: `${HUB_SELF_ADDRESSES_ENV} entry ${index + 1} is empty; it is a comma-separated list of IP addresses or hostnames`,
        },
      };
    }
    if (parseIp(entry) === null && !isHostname(entry)) {
      return {
        ok: false,
        error: {
          kind: 'invalidSelfAddresses',
          detail: `${HUB_SELF_ADDRESSES_ENV} entry ${index + 1} ("${entry}") is not an IP address or a hostname`,
        },
      };
    }
  }
  return { ok: true, value: entries };
};

// What main.ts runs before the hub answers anything: a malformed HUB_SELF_ADDRESSES stops the start.
export const checkSelfAddressesConfig = (): PolicyResult<
  ReadonlyArray<string>,
  InvalidSelfAddresses
> => parseSelfAddresses(process.env[HUB_SELF_ADDRESSES_ENV]);

// networkInterfaces throws when the operating system cannot list the interfaces; here that is a value.
const interfaceAddresses = (): PolicyResult<Array<string>, string> => {
  try {
    const addresses = Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? []).map((entry) => entry.address),
    );
    return { ok: true, value: addresses };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'the interfaces could not be listed';
    return { ok: false, error: reason };
  }
};

// Loopback is already blocked whole. A non-loopback entry with no cidr (the operating system could
// not derive one from its netmask) is an error, never skipped, since its subnet would be left open.
const interfaceSubnets = (): PolicyResult<Array<string>, string> => {
  try {
    const subnets: Array<string> = [];
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.internal) continue;
        if (entry.cidr === null) {
          return { ok: false, error: `interface ${name} has no subnet for ${entry.address}` };
        }
        subnets.push(entry.cidr);
      }
    }
    return { ok: true, value: subnets };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'the interfaces could not be listed';
    return { ok: false, error: reason };
  }
};

const defaultSelfAddresses = (): PolicyResult<ReadonlyArray<string>, string> => {
  const configured = checkSelfAddressesConfig();
  if (!configured.ok) return { ok: false, error: configured.error.detail };
  const onInterfaces = interfaceAddresses();
  if (!onInterfaces.ok) return onInterfaces;
  return { ok: true, value: [...onInterfaces.value, ...configured.value] };
};

const defaultResolve = async (
  host: string,
): Promise<PolicyResult<ReadonlyArray<string>, string>> => {
  try {
    const answers = await resolveAll(host, { all: true, verbatim: true });
    return { ok: true, value: answers.map((answer) => answer.address) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'the lookup failed';
    return { ok: false, error: reason };
  }
};

const DEFAULT_DEPENDENCIES: AddressPolicyDependencies = {
  resolve: defaultResolve,
  selfAddresses: defaultSelfAddresses,
  selfSubnets: interfaceSubnets,
};

type Unreachable = Extract<AddressRefusal, { kind: 'unreachable' }>;

const unreachable = (detail: string): PolicyResult<never, Unreachable> => ({
  ok: false,
  error: { kind: 'unreachable', detail },
});

/*
 * The addresses to vet for a host: the host itself when it is an IP literal (no lookup), otherwise
 * every answer for it. A host that cannot be resolved, resolves to nothing, or has an answer that
 * is not an IP literal is 'unreachable'. That holds for the hub admin too: the connector gets the
 * first answer as written, so it must be an IP literal whoever asks.
 */
const addressesOf = async (
  host: string,
  dependencies: AddressPolicyDependencies,
): Promise<PolicyResult<ReadonlyArray<string>, Unreachable>> => {
  if (parseIp(host) !== null) return { ok: true, value: [host] };
  const resolved = await dependencies.resolve(host);
  if (!resolved.ok) return unreachable(`${host} could not be resolved: ${resolved.error}`);
  if (resolved.value.length === 0) return unreachable(`${host} resolved to no address`);
  const notAnIp = resolved.value.find((answer) => parseIp(answer) === null);
  if (notAnIp !== undefined) {
    return unreachable(`${host} resolved to "${notAnIp}", which is not an IP address`);
  }
  return resolved;
};

/*
 * The hub's own addresses as IP literals: the IP entries as written, and every answer for each
 * hostname entry, looked up now, in parallel and never cached (the hub's public IP changes). An entry
 * that is neither an IP literal nor a hostname is an error; so is a hostname that cannot be resolved,
 * resolves to nothing or answers with a non-IP. Either way the caller refuses: with the address list
 * unchecked, nothing passes. O(S) time and memory for S entries, plus M parallel DNS lookups for M
 * hostnames.
 */
const resolveSelfEntries = async (
  entries: ReadonlyArray<string>,
  dependencies: AddressPolicyDependencies,
): Promise<PolicyResult<Array<string>, Unreachable>> => {
  const hostnames = entries.filter((entry) => parseIp(entry) === null);
  const malformed = hostnames.find((entry) => !isHostname(entry));
  if (malformed !== undefined) {
    return unreachable(
      `The hub's own addresses could not be read: "${malformed}" is not an IP address or a hostname`,
    );
  }
  const lookups = await Promise.all(
    hostnames.map(async (hostname) => addressesOf(hostname, dependencies)),
  );
  const addresses = entries.filter((entry) => parseIp(entry) !== null);
  for (const lookup of lookups) {
    if (!lookup.ok) {
      return unreachable(`The hub's own address list could not be checked: ${lookup.error.detail}`);
    }
    addresses.push(...lookup.value);
  }
  return { ok: true, value: addresses };
};

/*
 * Resolves `host` and returns the one IP the connector must connect to, or why not:
 * - 'blockedAddress' (with the offending address) when any answer is blocked for this user;
 * - 'unreachable' (with why) when the host is empty or too long, cannot be resolved, resolves to
 *   nothing or to an answer that is not an IP literal, or the hub's own address list cannot be read
 *   or holds an entry that is neither an IP literal nor a hostname, or a hostname in it cannot be
 *   resolved (see resolveSelfEntries), or the hub's own subnets cannot be read or hold an entry that
 *   is not a CIDR.
 * The hub admin is exempt from the blocklist, and from the lookups of the hub's own hostnames, not
 * from resolving the host. The vetted IP is the first answer in the resolver's order, as the resolver
 * gave it. With A answers, S own addresses, N own subnets and R blocked ranges: O(S + N + A x (R + N))
 * time, O(S + N + A) memory, plus one DNS lookup for a name and, for an ordinary user, one parallel
 * lookup per hostname in the hub's own address list.
 */
export const vetAddress = async (
  userId: number,
  host: string,
  dependencies: AddressPolicyDependencies = DEFAULT_DEPENDENCIES,
): Promise<PolicyResult<{ address: string }, AddressRefusal>> => {
  const trimmedHost = host.trim();
  if (trimmedHost === '') return unreachable('No host was given');
  if (trimmedHost.length > MAX_HOST_LENGTH) {
    return unreachable(`The host is longer than ${MAX_HOST_LENGTH} characters`);
  }
  const answers = await addressesOf(trimmedHost, dependencies);
  if (!answers.ok) return answers;
  const [vetted] = answers.value;
  if (vetted === undefined) return unreachable(`${trimmedHost} resolved to no address`);
  if (isHubAdmin(userId)) return { ok: true, value: { address: vetted } };

  const self = dependencies.selfAddresses();
  if (!self.ok) return unreachable(`The hub's own addresses could not be read: ${self.error}`);
  const selfLiterals = await resolveSelfEntries(self.value, dependencies);
  if (!selfLiterals.ok) return selfLiterals;
  const selfKeys = selfKeysOf(selfLiterals.value);
  if (!selfKeys.ok) {
    return unreachable(`The hub's own addresses could not be read: ${selfKeys.error}`);
  }
  const subnets = dependencies.selfSubnets();
  if (!subnets.ok) return unreachable(`The hub's own subnets could not be read: ${subnets.error}`);
  const selfSubnets = selfSubnetsOf(subnets.value);
  if (!selfSubnets.ok) {
    return unreachable(`The hub's own subnets could not be read: ${selfSubnets.error}`);
  }
  const blocked = answers.value.find((address) =>
    isBlocked(address, selfKeys.value, selfSubnets.value),
  );
  if (blocked !== undefined) {
    return { ok: false, error: { kind: 'blockedAddress', address: blocked } };
  }
  return { ok: true, value: { address: vetted } };
};
