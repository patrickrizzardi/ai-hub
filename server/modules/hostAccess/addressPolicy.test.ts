import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as dns from 'node:dns/promises';
import * as os from 'node:os';
import { checkSelfAddressesConfig, parseIp, parseSelfAddresses, vetAddress } from './addressPolicy';
import type { AddressPolicyDependencies, PolicyResult } from './addressPolicy';

/*
 * The address policy for server access (addressPolicy.ts): High tier (security: a user-supplied host
 * must never reach the hub's own network). The network is not ours, so DNS is a mock (`resolving`);
 * every other part is the real code. Each table names the bug it catches.
 */

const ORDINARY_USER = 1;
const HUB_ADMIN = 7;
const HUB_PUBLIC_ADDRESS = '203.0.113.7';

const noSelfAddresses: AddressPolicyDependencies['selfAddresses'] = () => ({ ok: true, value: [] });
const noSelfSubnets: AddressPolicyDependencies['selfSubnets'] = () => ({ ok: true, value: [] });
const noDnsAllowed: AddressPolicyDependencies['resolve'] = () =>
  Promise.reject(new Error('a literal address must not be looked up'));

const resolving = (
  answers: ReadonlyArray<string>,
  selfAddresses: ReadonlyArray<string> = [],
): AddressPolicyDependencies => ({
  resolve: () => Promise.resolve({ ok: true, value: answers }),
  selfAddresses: () => ({ ok: true, value: selfAddresses }),
  selfSubnets: noSelfSubnets,
});

const literal = (selfAddresses: ReadonlyArray<string> = []): AddressPolicyDependencies => ({
  resolve: noDnsAllowed,
  selfAddresses: () => ({ ok: true, value: selfAddresses }),
  selfSubnets: noSelfSubnets,
});

const outcomeOf = async (
  host: string,
  dependencies: AddressPolicyDependencies | undefined,
  userId = ORDINARY_USER,
): Promise<string> => {
  const result = await vetAddress(userId, host, dependencies);
  if (result.ok) return `ok ${result.value.address}`;
  return result.error.kind === 'blockedAddress' ? `blocked ${result.error.address}` : `unreachable`;
};

const savedEnv = {
  admin: process.env['HUB_ADMIN_USER_ID'],
  self: process.env['HUB_SELF_ADDRESSES'],
};
const restore = (name: string, saved: string | undefined): void => {
  if (saved === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = saved;
};

beforeEach(() => {
  process.env['HUB_ADMIN_USER_ID'] = String(HUB_ADMIN);
  Reflect.deleteProperty(process.env, 'HUB_SELF_ADDRESSES');
});
afterEach(() => {
  restore('HUB_ADMIN_USER_ID', savedEnv.admin);
  restore('HUB_SELF_ADDRESSES', savedEnv.self);
});

// Bug caught: a range is off by one, or missing, so an internal address is reachable by a user.
const blockedAddresses: Array<[range: string, address: string]> = [
  ['0.0.0.0/8', '0.0.0.0'],
  ['0.0.0.0/8', '0.255.255.255'],
  ['10/8', '10.0.0.0'],
  ['10/8', '10.255.255.255'],
  ['100.64/10', '100.64.0.0'],
  ['100.64/10', '100.127.255.255'],
  ['127/8', '127.0.0.1'],
  ['127/8', '127.0.0.0'],
  ['127/8', '127.255.255.255'],
  ['169.254/16', '169.254.0.0'],
  ['169.254/16', '169.254.169.254'],
  ['169.254/16', '169.254.255.255'],
  ['172.16/12', '172.16.0.0'],
  ['172.16/12', '172.31.255.255'],
  ['192.0.0/24', '192.0.0.0'],
  ['192.0.0/24', '192.0.0.255'],
  ['192.168/16', '192.168.0.0'],
  ['192.168/16', '192.168.255.255'],
  ['198.18/15', '198.18.0.0'],
  ['198.18/15', '198.19.255.255'],
  ['224/4', '224.0.0.0'],
  ['224/4', '239.255.255.255'],
  ['240/4', '240.0.0.0'],
  ['240/4', '255.255.255.255'],
  ['::/96', '::'],
  ['::/96', '::1'],
  ['::/96', '::2'],
  ['::/96', '::ffff:ffff'],
  ['fc00::/7', 'fc00::'],
  ['fc00::/7', 'fd12:3456::1'],
  ['fc00::/7', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['fe80::/10', 'fe80::'],
  ['fe80::/10', 'fe80::1'],
  ['fe80::/10', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['fec0::/10', 'fec0::'],
  ['fec0::/10', 'feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['ff00::/8', 'ff00::'],
  ['ff00::/8', 'ff02::1'],
  ['ff00::/8', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['64:ff9b:1::/48', '64:ff9b:1::1'],
  ['64:ff9b:1::/48', '64:ff9b:1:ffff:ffff:ffff:ffff:ffff'],
];

// Bug caught: a range is too wide, so a legitimate public server is refused.
const allowedAddresses: Array<[why: string, address: string]> = [
  ['just below 10/8', '9.255.255.255'],
  ['just above 10/8', '11.0.0.0'],
  ['just above 0/8', '1.0.0.0'],
  ['just below 100.64/10', '100.63.255.255'],
  ['just above 100.64/10', '100.128.0.0'],
  ['just below 127/8', '126.255.255.255'],
  ['just above 127/8', '128.0.0.0'],
  ['just below 169.254/16', '169.253.255.255'],
  ['just above 169.254/16', '169.255.0.0'],
  ['just below 172.16/12', '172.15.255.255'],
  ['just above 172.16/12', '172.32.0.0'],
  ['just below 192.0.0/24', '191.255.255.255'],
  ['just above 192.0.0/24', '192.0.1.0'],
  ['just below 192.168/16', '192.167.255.255'],
  ['just above 192.168/16', '192.169.0.0'],
  ['just below 198.18/15', '198.17.255.255'],
  ['just above 198.18/15', '198.20.0.0'],
  ['just below 224/4', '223.255.255.255'],
  ['a public IPv4', '8.8.8.8'],
  ['a public IPv6', '2001:4860:4860::8888'],
  ['just above ::/96', '::1:0:0'],
  ['just below fc00::/7', 'fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['just above fc00::/7 (below fe80::/10)', 'fe00::'],
  ['just below fe80::/10', 'fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ['just outside 64:ff9b:1::/48', '64:ff9b:2::1'],
];

describe('blocked ranges', () => {
  test.each(blockedAddresses)('%s: %s is refused', async (_range, address) => {
    expect(await outcomeOf(address, literal())).toBe(`blocked ${address}`);
  });

  test.each(allowedAddresses)('%s: %s is allowed and returned', async (_why, address) => {
    expect(await outcomeOf(address, literal())).toBe(`ok ${address}`);
  });
});

// Bug caught: an IPv4 address written as IPv6 (or a v6 form that carries one) walks past the v4 list.
const carriedAddresses: Array<[form: string, address: string, blocked: boolean]> = [
  ['mapped loopback, dotted', '::ffff:127.0.0.1', true],
  ['mapped loopback, hex', '::ffff:7f00:1', true],
  ['mapped loopback, expanded', '0:0:0:0:0:ffff:127.0.0.1', true],
  ['mapped private 10/8', '::ffff:10.1.2.3', true],
  ['mapped metadata', '::ffff:169.254.169.254', true],
  ['mapped 172.16/12 edge', '::ffff:172.31.255.255', true],
  ['mapped 100.64/10 edge', '::ffff:100.64.0.0', true],
  ['mapped 240/4', '::ffff:255.255.255.255', true],
  ['mapped 0/8', '::ffff:0.0.0.0', true],
  ['mapped just below 127/8', '::ffff:126.255.255.255', false],
  ['mapped public', '::ffff:8.8.8.8', false],
  ['translated (RFC 6145) loopback, dotted', '::ffff:0:127.0.0.1', true],
  ['translated (RFC 6145) metadata, hex', '::ffff:0:a9fe:a9fe', true],
  ['translated (RFC 6145) public', '::ffff:0:8.8.8.8', false],
  ['IPv4-compatible loopback', '::127.0.0.1', true],
  ['IPv4-compatible public (still inside ::/96)', '::8.8.8.8', true],
  ['NAT64 of loopback', '64:ff9b::7f00:1', true],
  ['NAT64 of metadata, dotted', '64:ff9b::169.254.169.254', true],
  ['NAT64 of a public address', '64:ff9b::8.8.8.8', false],
  ['6to4 of loopback', '2002:7f00:1::1', true],
  ['6to4 of 10/8', '2002:a00:1::', true],
  ['6to4 of a public address', '2002:808:808::1', false],
];

describe('IPv4 carried inside IPv6', () => {
  test.each(carriedAddresses)('%s: %s', async (_form, address, blocked) => {
    expect(await outcomeOf(address, literal())).toBe(
      blocked ? `blocked ${address}` : `ok ${address}`,
    );
  });
});

// Bug caught: notation (case, zone id, zero padding) changes the answer for the same address.
describe('IPv6 notation', () => {
  test.each([
    ['upper case', 'FD00::1'],
    ['fully expanded loopback', '0000:0000:0000:0000:0000:0000:0000:0001'],
    ['zone id', 'fe80::1%eth0'],
    ['zone id on a mapped form', '::ffff:10.0.0.1%lo'],
  ])('%s: %s is refused', async (_notation, address) => {
    expect(await outcomeOf(address, literal())).toBe(`blocked ${address}`);
  });
});

// Bug caught: the parser reads a malformed address as a valid one, so it is vetted as something else.
describe('parseIp', () => {
  test.each([
    '',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '1.2.3.256',
    '01.2.3.4',
    '1.2.3.-4',
    '1.2.3.4 ',
    '0x7f.0.0.1',
    '127.1',
    '2130706433',
    ':::',
    '1::2::3',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8::',
    '::g',
    '12345::1',
    '::1.2.3',
    '1.2.3.4::1',
    '::1.2.3.4:5',
    // a zone id is an interface name or index, never free text carried into the vetted IP
    '2001:db8::6%$(id)',
    '2001:db8::6%a b',
    '2001:db8::6%',
    '2001:db8::6%a%b',
    `2001:db8::6%${'a'.repeat(16)}`,
    'example.com',
  ])('%p is not an IP literal', (text) => {
    expect(parseIp(text)).toBeNull();
  });

  test.each([
    ['0.0.0.0', 4, 0n],
    ['255.255.255.255', 4, 4294967295n],
    ['::', 6, 0n],
    ['::1', 6, 1n],
    ['1::', 6, 2n ** 112n],
    ['::ffff:1.2.3.4', 6, 0xffff01020304n],
    ['1:2:3:4:5:6:7:8', 6, 0x00010002000300040005000600070008n],
    ['1:2:3:4:5:6:1.2.3.4', 6, 0x00010002000300040005000601020304n],
    // the longest legal "::" (it stands for one group) and the longest legal zone id
    ['1:2:3:4:5:6:7::', 6, 0x00010002000300040005000600070000n],
    ['::1%aaaaaaaaaaaaaaa', 6, 1n],
  ] as const)('%s reads as %p %p', (text, family, value) => {
    expect(parseIp(text)).toEqual({ family, value });
  });
});

describe("the hub's own addresses", () => {
  // Bug caught: the hub reachable at its own public address, which no range lists.
  test.each([
    [HUB_PUBLIC_ADDRESS, `blocked ${HUB_PUBLIC_ADDRESS}`],
    ['203.0.113.6', 'ok 203.0.113.6'],
    ['203.0.113.8', 'ok 203.0.113.8'],
    ['::ffff:203.0.113.7', 'blocked ::ffff:203.0.113.7'],
    ['2001:db8::5', 'blocked 2001:db8::5'],
    ['2001:db8:0:0:0:0:0:5', 'blocked 2001:db8:0:0:0:0:0:5'],
    ['2001:db8::6', 'ok 2001:db8::6'],
  ])('%s with the hub at %p and 2001:db8::5 is %p', async (address, expected) => {
    expect(await outcomeOf(address, literal([HUB_PUBLIC_ADDRESS, '2001:db8::5']))).toBe(expected);
  });

  // Bug caught: the hub's own addresses are checked for a literal host only, so a name that
  // resolves to one is connected to.
  test("a name resolving to the hub's own address is refused", async () => {
    const dependencies = resolving([HUB_PUBLIC_ADDRESS], [HUB_PUBLIC_ADDRESS]);
    expect(await outcomeOf('hub.example.com', dependencies)).toBe(`blocked ${HUB_PUBLIC_ADDRESS}`);
  });

  // The operating system call (node:os) is not ours, so it is replaced; a real interface list proves
  // nothing in a container, where every address is loopback or private and range-blocked anyway.
  describe('with the operating system listing the hub interfaces', () => {
    const interfaceAddress = '198.51.100.9';
    const interfaceEntry: os.NetworkInterfaceInfo = {
      address: interfaceAddress,
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: '00:00:00:00:00:00',
      internal: false,
      // Deliberately not the subnet of `address`: a real cidr contains its own address, so the
      // subnet check would block it too and this test would pass with the address list unread.
      cidr: '192.0.2.0/24',
    };

    // Bug caught: the interface addresses are never read, so the hub can be pointed at its own
    // public interface address, which no range lists. (The subnet check alone would hide it.)
    test('an address on a network interface is refused and its neighbour is allowed', async () => {
      const listing = spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [interfaceEntry] });
      try {
        const own = await vetAddress(ORDINARY_USER, interfaceAddress);
        const neighbour = await vetAddress(ORDINARY_USER, '198.51.100.10');
        expect(own).toEqual({
          ok: false,
          error: { kind: 'blockedAddress', address: interfaceAddress },
        });
        expect(neighbour).toEqual({ ok: true, value: { address: '198.51.100.10' } });
      } finally {
        listing.mockRestore();
      }
    });

    // Bug caught: a failing interface listing throws out of vetAddress, or reads as "no interfaces",
    // leaving the hub's own addresses open.
    test("a failing interface listing makes an ordinary user's host unreachable, as a value", async () => {
      const listing = spyOn(os, 'networkInterfaces').mockImplementation(() => {
        throw new Error('uv_interface_addresses failed');
      });
      try {
        expect(await vetAddress(ORDINARY_USER, '8.8.8.8')).toEqual({
          ok: false,
          error: {
            kind: 'unreachable',
            detail: "The hub's own addresses could not be read: uv_interface_addresses failed",
          },
        });
      } finally {
        listing.mockRestore();
      }
    });
  });

  // Bug caught: HUB_SELF_ADDRESSES is ignored by the real policy (default dependencies).
  test.each([
    [HUB_PUBLIC_ADDRESS, `blocked ${HUB_PUBLIC_ADDRESS}`],
    ['2001:db8::5', 'blocked 2001:db8::5'],
    ['203.0.113.6', 'ok 203.0.113.6'],
  ])("HUB_SELF_ADDRESSES lists the hub's own address: %s is %p", async (address, expected) => {
    process.env['HUB_SELF_ADDRESSES'] = ` ${HUB_PUBLIC_ADDRESS} , 2001:db8::5`;
    const result = await vetAddress(ORDINARY_USER, address);
    expect(
      result.ok
        ? `ok ${result.value.address}`
        : `blocked ${(result.error as { address: string }).address}`,
    ).toBe(expected);
  });

  // Bug caught: a malformed list is dropped silently at connect time, leaving the address open.
  test("a malformed HUB_SELF_ADDRESSES makes every ordinary user's host unreachable, naming the variable", async () => {
    process.env['HUB_SELF_ADDRESSES'] = 'https://hub.example.com';
    const result = await vetAddress(ORDINARY_USER, '8.8.8.8');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('unreachable');
    expect(JSON.stringify(result.error)).toContain('HUB_SELF_ADDRESSES');
  });
});

/*
 * The hub's subnets: High tier (security). The operating system call (node:os) is replaced, as above.
 * Bug caught by the whole block: only the hub's exact interface addresses are blocked, so in a VPC or
 * on a public subnet a user reaches the hub's neighbours, which are firewalled from the internet only.
 */
describe("the hub's own subnets", () => {
  const interfaceEntry = (
    address: string,
    cidr: string | null,
    family: 'IPv4' | 'IPv6',
    internal = false,
  ): os.NetworkInterfaceInfo =>
    ({
      address,
      netmask: '',
      family,
      mac: '00:00:00:00:00:00',
      internal,
      cidr,
      ...(family === 'IPv6' ? { scopeid: 0 } : {}),
    }) as os.NetworkInterfaceInfo;

  const vetWithListing = async (
    interfaces: NodeJS.Dict<Array<os.NetworkInterfaceInfo>>,
    address: string,
    userId = ORDINARY_USER,
  ): Promise<string> => {
    const listing = spyOn(os, 'networkInterfaces').mockReturnValue(interfaces);
    try {
      const result = await vetAddress(userId, address);
      if (result.ok) return `ok ${result.value.address}`;
      return result.error.kind === 'blockedAddress'
        ? `blocked ${result.error.address}`
        : 'unreachable';
    } finally {
      listing.mockRestore();
    }
  };

  const vetWithInterfaces = (
    entries: ReadonlyArray<os.NetworkInterfaceInfo>,
    address: string,
    userId = ORDINARY_USER,
  ): Promise<string> => vetWithListing({ eth0: [...entries] }, address, userId);

  const ipv4Subnet = [interfaceEntry('198.51.100.9', '198.51.100.9/24', 'IPv4')];
  const ipv6Subnet = [interfaceEntry('2001:db8:1:2::9', '2001:db8:1:2::9/64', 'IPv6')];

  // Bugs caught: an off-by-one at either end of the subnet, or the prefix length ignored.
  test.each([
    ['network address', '198.51.100.0', 'blocked 198.51.100.0'],
    ['a neighbour', '198.51.100.200', 'blocked 198.51.100.200'],
    ['last address', '198.51.100.255', 'blocked 198.51.100.255'],
    ['first address after', '198.51.101.0', 'ok 198.51.101.0'],
    ['last address before', '198.51.99.255', 'ok 198.51.99.255'],
  ])('IPv4 /24: %s (%s) is %p', async (_what, address, expected) => {
    expect(await vetWithInterfaces(ipv4Subnet, address)).toBe(expected);
  });

  // Bug caught: the IPv6 prefix is cut at the wrong bit, or IPv6 subnets are skipped.
  test.each([
    ['a neighbour', '2001:db8:1:2::77', 'blocked 2001:db8:1:2::77'],
    [
      'last address',
      '2001:db8:1:2:ffff:ffff:ffff:ffff',
      'blocked 2001:db8:1:2:ffff:ffff:ffff:ffff',
    ],
    ['first address after', '2001:db8:1:3::', 'ok 2001:db8:1:3::'],
    [
      'last address before',
      '2001:db8:1:1:ffff:ffff:ffff:ffff',
      'ok 2001:db8:1:1:ffff:ffff:ffff:ffff',
    ],
  ])('IPv6 /64: %s (%s) is %p', async (_what, address, expected) => {
    expect(await vetWithInterfaces(ipv6Subnet, address)).toBe(expected);
  });

  // Bug caught: a neighbour reached through a mapped, translated, NAT64 or 6to4 form of its IPv4.
  test.each([
    ['::ffff:198.51.100.200'],
    ['::ffff:0:198.51.100.200'],
    ['64:ff9b::198.51.100.200'],
    ['2002:c633:64c8::1'],
  ])('%s carries a neighbour IPv4 and is refused', async (address) => {
    expect(await vetWithInterfaces(ipv4Subnet, address)).toBe(`blocked ${address}`);
  });

  // Bug caught: the exemption is lost, or the admin is refused the hub's neighbours.
  test.each([
    ['IPv4', ipv4Subnet, '198.51.100.200'],
    ['IPv6', ipv6Subnet, '2001:db8:1:2::77'],
  ])('the hub admin may use a neighbour on the %s subnet', async (_family, entries, address) => {
    expect(await vetWithInterfaces(entries, address, HUB_ADMIN)).toBe(`ok ${address}`);
  });

  // Bug caught: a cidr that does not parse is skipped, leaving the subnet open; or a loopback
  // interface's subnet is treated as a hub subnet.
  test.each([
    ['text', 'not-a-cidr'],
    ['no prefix length', '198.51.100.9'],
    ['a prefix longer than IPv4', '198.51.100.9/33'],
    ['a prefix longer than IPv6', '2001:db8::9/129'],
    ['a signed prefix length', '198.51.100.9/-1'],
    ['an address that is not an IP', 'nope/24'],
    ['no cidr at all', null],
  ])('a non-loopback interface cidr of %s makes the host unreachable', async (_what, cidr) => {
    const entries = [interfaceEntry('198.51.100.9', cidr, 'IPv4')];
    expect(await vetWithInterfaces(entries, '8.8.8.8')).toBe('unreachable');
  });

  // Bugs caught: a /0 read as "no subnet" (the whole network stays open); a /0 of one family
  // spilling over to the other; a /32 or /128 widened past the single address.
  test.each([
    ['IPv4 /0 covers every IPv4 address', '198.51.100.9/0', 'IPv4', '8.8.8.8', 'blocked 8.8.8.8'],
    [
      'IPv4 /32 ends below the address',
      '198.51.100.9/32',
      'IPv4',
      '198.51.100.8',
      'ok 198.51.100.8',
    ],
    [
      'IPv4 /32 ends above the address',
      '198.51.100.9/32',
      'IPv4',
      '198.51.100.10',
      'ok 198.51.100.10',
    ],
    [
      'IPv6 /0 covers every IPv6 address',
      '2001:db8::9/0',
      'IPv6',
      '2001:4860:4860::8888',
      'blocked 2001:4860:4860::8888',
    ],
    ['IPv6 /0 does not cover an IPv4 address', '2001:db8::9/0', 'IPv6', '8.8.8.8', 'ok 8.8.8.8'],
    [
      'IPv6 /128 ends below the address',
      '2001:db8::9/128',
      'IPv6',
      '2001:db8::8',
      'ok 2001:db8::8',
    ],
    [
      'IPv6 /128 ends above the address',
      '2001:db8::9/128',
      'IPv6',
      '2001:db8::a',
      'ok 2001:db8::a',
    ],
  ] as const)('%s', async (_what, cidr, family, address, expected) => {
    const [interfaceAddress = ''] = cidr.split('/');
    const entries = [interfaceEntry(interfaceAddress, cidr, family)];
    expect(await vetWithInterfaces(entries, address)).toBe(expected);
  });

  // Bugs caught: only the first interface (or the first entry of one) is read, or an interface the
  // operating system lists without entries ends the scan, so the subnets after it stay open.
  test.each([
    ['a neighbour on the first interface', '198.51.100.200', 'blocked 198.51.100.200'],
    ['a neighbour on the IPv6 entry of the second', '2001:db8:1:2::77', 'blocked 2001:db8:1:2::77'],
    ['a neighbour on the IPv4 entry of the second', '203.0.113.12', 'blocked 203.0.113.12'],
    ['just outside the IPv4 entry of the second', '203.0.113.16', 'ok 203.0.113.16'],
    ['an address on none of them', '8.8.8.8', 'ok 8.8.8.8'],
  ])('with several interfaces, %s (%s) is %p', async (_what, address, expected) => {
    const interfaces = {
      lo: [interfaceEntry('127.0.0.1', '127.0.0.1/8', 'IPv4', true)],
      down0: undefined,
      eth0: ipv4Subnet,
      eth1: [...ipv6Subnet, interfaceEntry('203.0.113.5', '203.0.113.5/28', 'IPv4')],
    };
    expect(await vetWithListing(interfaces, address)).toBe(expected);
  });

  // Bug caught: a loopback interface's unreadable cidr stops every user, or is read as a subnet.
  test('a loopback interface is not a hub subnet and its cidr is not read', async () => {
    const entries = [interfaceEntry('127.0.0.1', 'garbage', 'IPv4', true)];
    expect(await vetWithInterfaces(entries, '8.8.8.8')).toBe('ok 8.8.8.8');
  });
});

// Bug caught: a name that resolves to an internal address, or to a mix, is connected to.
describe('hostnames', () => {
  test.each([
    ['one private answer', ['10.0.0.5'], 'blocked 10.0.0.5'],
    ['metadata', ['169.254.169.254'], 'blocked 169.254.169.254'],
    ['loopback v6', ['::1'], 'blocked ::1'],
    ['mapped loopback', ['::ffff:127.0.0.1'], 'blocked ::ffff:127.0.0.1'],
    ['public then private (mixed)', ['8.8.8.8', '10.0.0.5'], 'blocked 10.0.0.5'],
    ['private then public (mixed)', ['10.0.0.5', '8.8.8.8'], 'blocked 10.0.0.5'],
    ['public v4 and private v6', ['8.8.8.8', 'fd00::1'], 'blocked fd00::1'],
    [
      'public v4 and public v6: the first is returned',
      ['8.8.8.8', '2001:4860:4860::8888'],
      'ok 8.8.8.8',
    ],
    [
      'public v6 first: the first is returned',
      ['2001:4860:4860::8888', '8.8.8.8'],
      'ok 2001:4860:4860::8888',
    ],
    ['one public answer', ['93.184.216.34'], 'ok 93.184.216.34'],
  ])('%s', async (_name, answers, expected) => {
    expect(await outcomeOf('server.example.com', resolving(answers))).toBe(expected);
  });

  // Bug caught: a legacy spelling of 127.0.0.1 slips through because it does not parse as a literal.
  test('a host the resolver reads as 127.0.0.1 (such as "127.1") is refused by its answer', async () => {
    expect(await outcomeOf('127.1', resolving(['127.0.0.1']))).toBe('blocked 127.0.0.1');
  });

  const failure = (): AddressPolicyDependencies => ({
    resolve: () => Promise.resolve({ ok: false, error: 'ENOTFOUND' }),
    selfAddresses: noSelfAddresses,
    selfSubnets: noSelfSubnets,
  });

  // Bug caught: a failed lookup is read as "no answer to block", so the host is allowed, or its
  // reason is lost.
  test('a lookup that fails is unreachable, naming the host and why', async () => {
    const result = await vetAddress(ORDINARY_USER, 'nope.example.com', failure());
    expect(result).toEqual({
      ok: false,
      error: { kind: 'unreachable', detail: 'nope.example.com could not be resolved: ENOTFOUND' },
    });
  });

  // Bug caught: an empty answer list blocks nothing and vets no address, so the host passes.
  test('a lookup that answers nothing is unreachable', async () => {
    expect(await outcomeOf('empty.example.com', resolving([]))).toBe('unreachable');
  });

  // Bug caught: an empty host is looked up (a resolver may read it as the local host).
  test.each([
    ['empty', ''],
    ['blank', '   '],
    ['one character over the 253 limit', 'a'.repeat(254)],
  ])('a host that is %s is unreachable without a lookup', async (_name, host) => {
    expect(await outcomeOf(host, literal())).toBe('unreachable');
  });

  // Bug caught: the length limit is off by one, so a legal 253-character name is refused.
  test('a host of exactly 253 characters is looked up', async () => {
    const longestName = 'a'.repeat(253);
    expect(await outcomeOf(longestName, resolving(['8.8.8.8']))).toBe('ok 8.8.8.8');
  });

  // Bug caught: a literal is looked up (and may answer differently), or padding makes it a name.
  test('a literal address is not looked up and is trimmed', async () => {
    expect(await outcomeOf(' 8.8.8.8 ', literal())).toBe('ok 8.8.8.8');
  });

  // Bug caught: a self address that is unreadable, or not an IP, is dropped and so left open.
  test.each([
    ['cannot be read', { ok: false, error: 'bad' }],
    [
      'holds an entry that is neither an IP nor a hostname',
      { ok: true, value: ['hub.example.com:22'] },
    ],
  ] as const)("a host is unreachable when the hub's own address list %s", async (_what, own) => {
    const dependencies: AddressPolicyDependencies = {
      resolve: noDnsAllowed,
      selfAddresses: (): PolicyResult<ReadonlyArray<string>, string> => own,
      selfSubnets: noSelfSubnets,
    };
    expect(await outcomeOf('8.8.8.8', dependencies)).toBe('unreachable');
  });

  // Bug caught: a resolver answer that is not an IP is handed on as the "vetted" IP; the hub admin
  // skips the blocklist, so only this check stops it.
  test.each([
    ['an ordinary user', ORDINARY_USER],
    ['the hub admin', HUB_ADMIN],
  ])('an answer that is not an IP literal is unreachable for %s', async (_who, userId) => {
    expect(await outcomeOf('server.example.com', resolving(['8.8.8.8', '$(id)']), userId)).toBe(
      'unreachable',
    );
  });
});

/*
 * The real resolver call (the default dependencies): High tier (security). The network is not ours,
 * so only `lookup` of node:dns/promises and the interface listing of node:os are replaced; the
 * hub's interfaces are replaced by none so the result does not depend on the machine running this.
 */
describe('the default resolver', () => {
  const vetResolved = async (
    answers: ReadonlyArray<{ address: string; family: 4 | 6 }> | Error,
    userId = ORDINARY_USER,
  ): Promise<{ outcome: string; lookups: Array<unknown> }> => {
    const interfaces = spyOn(os, 'networkInterfaces').mockReturnValue({});
    const lookup = spyOn(dns, 'lookup');
    if (answers instanceof Error) lookup.mockRejectedValue(answers);
    else lookup.mockResolvedValue([...answers] as never);
    try {
      return {
        outcome: await outcomeOf('server.example.com', undefined, userId),
        lookups: lookup.mock.calls,
      };
    } finally {
      lookup.mockRestore();
      interfaces.mockRestore();
    }
  };

  // Bug caught: only one answer (or one family) is requested, so an AAAA answer of ::1 behind a
  // public A answer is never vetted; or the resolver's order is lost and the first answer changes.
  test('asks for every A and AAAA answer in the resolver order and vets all of them', async () => {
    const { outcome, lookups } = await vetResolved([
      { address: '8.8.8.8', family: 4 },
      { address: '::1', family: 6 },
    ]);
    expect(outcome).toBe('blocked ::1');
    expect(lookups).toEqual([['server.example.com', { all: true, verbatim: true }]]);
  });

  test('returns the first answer of the resolver when every answer is public', async () => {
    const { outcome } = await vetResolved([
      { address: '2001:4860:4860::8888', family: 6 },
      { address: '8.8.8.8', family: 4 },
    ]);
    expect(outcome).toBe('ok 2001:4860:4860::8888');
  });

  // Bug caught: a rejected lookup is thrown out of vetAddress instead of returned as a value, for the
  // hub admin too, who skips the blocklist but not the resolution.
  test.each([
    ['an ordinary user', ORDINARY_USER],
    ['the hub admin', HUB_ADMIN],
  ])('a lookup that rejects is unreachable for %s', async (_who, userId) => {
    const { outcome } = await vetResolved(new Error('getaddrinfo ENOTFOUND'), userId);
    expect(outcome).toBe('unreachable');
  });

  test('a lookup that rejects names the host and why', async () => {
    const interfaces = spyOn(os, 'networkInterfaces').mockReturnValue({});
    const lookup = spyOn(dns, 'lookup').mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    try {
      expect(await vetAddress(ORDINARY_USER, 'server.example.com')).toEqual({
        ok: false,
        error: {
          kind: 'unreachable',
          detail: 'server.example.com could not be resolved: getaddrinfo ENOTFOUND',
        },
      });
    } finally {
      lookup.mockRestore();
      interfaces.mockRestore();
    }
  });
});

// Bug caught: the exemption leaks to other users, or the admin is refused, or the admin is vetted
// against a host that was never resolved.
describe('the hub admin', () => {
  test.each([
    ['loopback', '127.0.0.1'],
    ['metadata', '169.254.169.254'],
    ['private', '192.168.1.10'],
    ["the hub's own address", HUB_PUBLIC_ADDRESS],
  ])('may use %s: %s', async (_what, address) => {
    expect(await outcomeOf(address, literal([HUB_PUBLIC_ADDRESS]), HUB_ADMIN)).toBe(
      `ok ${address}`,
    );
  });

  test('may use a name that resolves to a private address, and gets the resolved IP', async () => {
    expect(await outcomeOf('nas.lan', resolving(['192.168.1.10']), HUB_ADMIN)).toBe(
      'ok 192.168.1.10',
    );
  });

  test('is still refused as unreachable when the name does not resolve', async () => {
    expect(await outcomeOf('nope.lan', resolving([]), HUB_ADMIN)).toBe('unreachable');
  });

  test('another user is refused the same host', async () => {
    expect(await outcomeOf('127.0.0.1', literal(), HUB_ADMIN + 1)).toBe('blocked 127.0.0.1');
  });

  test.each([
    ['unset', undefined],
    ['not a number', 'admin'],
    ['zero', '0'],
    ['negative', '-7'],
    ['padded', '07'],
  ])('with HUB_ADMIN_USER_ID %s nobody is exempt', async (_what, value) => {
    if (value === undefined) Reflect.deleteProperty(process.env, 'HUB_ADMIN_USER_ID');
    else process.env['HUB_ADMIN_USER_ID'] = value;
    expect(await outcomeOf('127.0.0.1', literal(), HUB_ADMIN)).toBe('blocked 127.0.0.1');
  });
});

const LONGEST_HOSTNAME = [...'abcd']
  .map((first) => `${first}${'a'.repeat(62)}`)
  .join('.')
  .slice(0, 253);

// Bug caught: a typo in HUB_SELF_ADDRESSES is dropped, leaving the hub's own address open, or a good
// name is refused. Each table row is one malformed (or accepted) form of an entry; the parser holds
// the only start-time check, so each form is its own way to be wrong.
describe('parseSelfAddresses', () => {
  test.each([
    ['unset', undefined, []],
    ['empty', '', []],
    ['blank', '  ', []],
    ['one', '203.0.113.7', ['203.0.113.7']],
    ['two, padded', ' 203.0.113.7 , 2001:db8::5 ', ['203.0.113.7', '2001:db8::5']],
    ['a single-label name', 'localhost', ['localhost']],
    ['a mix of names and IPs', 'hub.example.com,203.0.113.7', ['hub.example.com', '203.0.113.7']],
    ['a 63-character label', `${'a'.repeat(63)}.example`, [`${'a'.repeat(63)}.example`]],
    ['a 253-character name', LONGEST_HOSTNAME, [LONGEST_HOSTNAME]],
  ])('%s is accepted', (_name, raw, expected) => {
    expect(parseSelfAddresses(raw)).toEqual({ ok: true, value: expected });
  });

  test.each([
    [
      'a bad octet',
      '10.0.0.1,999.1.1.1',
      'entry 2 ("999.1.1.1") is not an IP address or a hostname',
    ],
    ['a CIDR', '10.0.0.0/8', 'entry 1 ("10.0.0.0/8") is not an IP address or a hostname'],
    ['a trailing comma', '10.0.0.1,', 'entry 2 is empty'],
    ['a doubled comma', '10.0.0.1,,10.0.0.2', 'entry 2 is empty'],
    ['a scheme', 'https://hub.example.com', 'entry 1 ("https://hub.example.com") is not'],
    ['a port', 'hub.example.com:22', 'entry 1 ("hub.example.com:22") is not'],
    ['a path', 'hub.example.com/admin', 'entry 1 ("hub.example.com/admin") is not'],
    ['a space inside', 'hub example.com', 'entry 1 ("hub example.com") is not'],
    ['an underscore', 'hub_1.example.com', 'entry 1 ("hub_1.example.com") is not'],
    ['a label starting with a hyphen', '-hub.example.com', 'entry 1 ("-hub.example.com") is not'],
    ['a label ending with a hyphen', 'hub-.example.com', 'entry 1 ("hub-.example.com") is not'],
    ['an empty label', 'hub..example.com', 'entry 1 ("hub..example.com") is not'],
    ['a trailing dot', 'hub.example.com.', 'entry 1 ("hub.example.com.") is not'],
    ['a 64-character label', `${'a'.repeat(64)}.example`, 'entry 1 ("aaaa'],
    ['a name over 253 characters', `a${LONGEST_HOSTNAME}`, 'entry 1 ("aaaa'],
  ])('%s is refused, naming the variable and the entry', (_name, raw, expectedPart) => {
    const result = parseSelfAddresses(raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('invalidSelfAddresses');
    expect(result.error.detail).toContain('HUB_SELF_ADDRESSES');
    expect(result.error.detail).toContain(expectedPart);
  });
});

/*
 * Hostnames in HUB_SELF_ADDRESSES: High tier (security: the hub's own public address, which a home
 * connection changes). DNS is the injected `resolve`; the answers sit in a table the test changes
 * between checks.
 */
describe('HUB_SELF_ADDRESSES hostnames', () => {
  type Answer = PolicyResult<ReadonlyArray<string>, string>;
  const answering = (table: Map<string, Answer>) => {
    const asked: Array<string> = [];
    const dependencies: AddressPolicyDependencies = {
      resolve: (host) => {
        asked.push(host);
        return Promise.resolve(table.get(host) ?? { ok: false, error: 'ENOTFOUND' });
      },
      selfAddresses: () => ({ ok: true, value: ['hub.example.com'] }),
      selfSubnets: noSelfSubnets,
    };
    return { dependencies, asked };
  };
  const found = (...addresses: Array<string>): Answer => ({ ok: true, value: addresses });

  // Bug caught: Chief's own line is refused at start, or a hostname is looked up at start (a DNS
  // outage would then keep the hub from starting).
  test("Chief's line parses and starts the hub with no lookup", () => {
    process.env['HUB_SELF_ADDRESSES'] = 'hub.redact.digital,editor.redact.digital';
    const lookup = spyOn(dns, 'lookup');
    try {
      expect(checkSelfAddressesConfig()).toEqual({
        ok: true,
        value: ['hub.redact.digital', 'editor.redact.digital'],
      });
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  // Bug caught: a listed name is not resolved at connect time, or its answers are not read as the
  // hub's own, so a user reaches the hub through its public IP. The neighbour proves it is exact.
  test.each([
    ['the hub IP', HUB_PUBLIC_ADDRESS, `blocked ${HUB_PUBLIC_ADDRESS}`],
    ['its neighbour', '203.0.113.8', 'ok 203.0.113.8'],
  ])('a name resolving to the hub blocks a user: target %s', async (_what, target, expected) => {
    const { dependencies } = answering(new Map([['hub.example.com', found(HUB_PUBLIC_ADDRESS)]]));
    expect(await outcomeOf(target, dependencies)).toBe(expected);
  });

  // Bug caught: the lookup is cached or done once, so after the ISP changes the IP the old address
  // stays blocked and the new one is open.
  test('the block follows the name when its answer changes between two checks', async () => {
    const table = new Map([['hub.example.com', found('203.0.113.7')]]);
    const { dependencies, asked } = answering(table);
    const before = [
      await outcomeOf('203.0.113.7', dependencies),
      await outcomeOf('198.51.100.9', dependencies),
    ];
    table.set('hub.example.com', found('198.51.100.9'));
    const after = [
      await outcomeOf('203.0.113.7', dependencies),
      await outcomeOf('198.51.100.9', dependencies),
    ];
    expect(before).toEqual(['blocked 203.0.113.7', 'ok 198.51.100.9']);
    expect(after).toEqual(['ok 203.0.113.7', 'blocked 198.51.100.9']);
    expect(asked).toHaveLength(4);
  });

  // Bug caught: a listed name that does not resolve is skipped, which leaves the hub's own address
  // open exactly when DNS is down (fail open); or the message does not name the entry.
  test.each([
    ['cannot be resolved', { ok: false, error: 'ENOTFOUND' } as Answer],
    ['resolves to nothing', found()],
    ['answers with a non-IP', found('$(id)')],
  ])('a listed name that %s refuses a user, naming it', async (_what, answer) => {
    const { dependencies } = answering(new Map([['hub.example.com', answer]]));
    const result = await vetAddress(ORDINARY_USER, '8.8.8.8', dependencies);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('unreachable');
    const detail = (result.error as { detail: string }).detail;
    expect(detail).toContain('hub.example.com');
    expect(detail).toContain("The hub's own address list could not be checked");
  });

  // Bug caught: the hub admin is refused (or made to wait on DNS) because a listed name fails, so
  // one DNS outage locks the owner out of their own server.
  test('the hub admin passes when a listed name fails, with no lookup of it', async () => {
    const { dependencies, asked } = answering(new Map());
    expect(await outcomeOf('127.0.0.1', dependencies, HUB_ADMIN)).toBe('ok 127.0.0.1');
    expect(asked).toEqual([]);
  });

  // Bug caught: only IPv4 answers are read as the hub's own, so an IPv4-mapped IPv6 answer lets the
  // IPv4 target through (the same rule as for an IP literal).
  test.each([
    ['an IPv4 target', '203.0.113.7'],
    ['the mapped form of it', '::ffff:203.0.113.7'],
  ])('a mapped answer of a listed name blocks %s', async (_what, target) => {
    const { dependencies } = answering(new Map([['hub.example.com', found('::ffff:203.0.113.7')]]));
    expect(await outcomeOf(target, dependencies)).toBe(`blocked ${target}`);
  });

  // Bug caught: the listed names are looked up one after the other, so each connect check waits for
  // the sum of the lookups. The first name answers only once the second has been asked, which
  // would stall (and time out) if the lookups were sequential.
  test('the listed names are looked up in parallel', async () => {
    const secondAsked = Promise.withResolvers<void>();
    const dependencies: AddressPolicyDependencies = {
      resolve: async (host) => {
        if (host === 'first.example.com') await secondAsked.promise;
        else secondAsked.resolve();
        return { ok: true, value: ['198.51.100.9'] };
      },
      selfAddresses: () => ({ ok: true, value: ['first.example.com', 'second.example.com'] }),
      selfSubnets: noSelfSubnets,
    };
    expect(await outcomeOf('8.8.8.8', dependencies)).toBe('ok 8.8.8.8');
  });
});
