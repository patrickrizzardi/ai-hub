import { describe, expect, test } from 'bun:test';

import type {
  ToolchainFailure,
  ToolchainVersionView,
  ToolchainView,
} from '@shared/validation/Toolchains';

import { agoWords, formatSize, nameList } from './format';
import { failureWords, inUseReason, refusalWords } from './refusals';
import { failedAnchors, toolchainCounts } from './summary';
import { versionProblem } from './versions';

const MB = 1024 * 1024;
const GB = 1024 * MB;

const version = (
  name: string,
  extra: Partial<ToolchainVersionView> = {},
): ToolchainVersionView => ({
  version: name,
  allowed: true,
  verified: true,
  state: 'notInstalled',
  diskBytes: null,
  installedAt: null,
  failure: null,
  usedBy: [],
  ...extra,
});

const toolchain = (name: string, versions: Array<ToolchainVersionView>): ToolchainView => ({
  toolchain: name,
  label: name === 'node' ? 'Node.js' : name,
  vendor: name === 'node' ? 'nodejs.org' : `${name}.example`,
  enabled: true,
  versions,
  diskBytes: 0,
  updatedAt: null,
  installRevision: Date.parse('2026-11-01T08:00:00.000Z'),
});

const apiError = (code: string, message = 'the hub’s words'): Error =>
  Object.assign(new Error(message), { status: 409, body: { error: message, code }, issues: [] });

// Bug: a size one step under a unit boundary reads "1024 MB" or "1024 KB", and one over it loses its
// unit, so a 1.00 GB cache is listed as 1024 MB beside a sum that says 1.00 GB. Tier: High (a
// formatter, per the Frontend SOP).
describe('formatSize', () => {
  test.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [MB - 300, '1 MB'],
    [213 * MB, '213 MB'],
    [GB - 1, '1.00 GB'],
    [GB, '1.00 GB'],
    [1.07 * GB, '1.07 GB'],
  ])('%d bytes is %s', (bytes, written) => {
    expect(formatSize(bytes)).toBe(written);
  });
});

// Bug: a time reads "0 hours ago" or "1 hours ago", or a row freshly failed reads "1 min ago".
// Tier: High (a formatter).
describe('agoWords', () => {
  test.each([
    [10_000, 'just now'],
    [44_000, 'just now'],
    [45_000, '1 min ago'],
    [4 * 60_000, '4 min ago'],
    [59.6 * 60_000, '1 hour ago'],
    [3 * 3_600_000, '3 hours ago'],
    [23.9 * 3_600_000, '1 day ago'],
    [12 * 86_400_000, '12 days ago'],
  ])('%d ms ago is %s', (ms, written) => {
    expect(agoWords(ms)).toBe(written);
  });
});

describe('nameList', () => {
  test.each([
    [[], ''],
    [['Storefront'], 'Storefront'],
    [['Storefront', 'Game server'], 'Storefront and Game server'],
    [['A', 'B', 'C'], 'A, B and C'],
  ])('%j reads %s', (names, written) => {
    expect(nameList(names)).toBe(written);
  });
});

// Bug: a refusal reads in the hub's log wording on a screen that has its own words, names the wrong
// toolchain, or says "their" for one project. Tier: High (the table of codes the owner can reach).
describe('refusalWords', () => {
  const node = toolchain('node', [
    version('22.11.0', { usedBy: [{ projectId: 1, name: 'Storefront' }] }),
    version('20.18.1'),
  ]);
  const busy = toolchain('node', [
    version('22.11.0', {
      usedBy: [
        { projectId: 1, name: 'Storefront' },
        { projectId: 2, name: 'Game server' },
      ],
    }),
  ]);
  test.each([
    [
      'toolchainInUse',
      node,
      undefined,
      'Node can’t be turned off: Storefront picks versions of it. Take Node off its Toolchains tab, then try again.',
    ],
    [
      'toolchainInUse',
      busy,
      undefined,
      'Node can’t be turned off: Storefront and Game server pick versions of it. Take Node off their Toolchains tab, then try again.',
    ],
    [
      'versionNotFound',
      node,
      '22.99.0',
      'Node 22.99.0 isn’t on nodejs.org. Check the number on the releases page, then try again.',
    ],
    ['versionAlreadyAllowed', node, '20.18.1', '20.18.1 is already on the list.'],
    ['tooManyVersions', node, '21.0.0', 'Node allows at most 20 versions. Remove one first.'],
    [
      'versionInvalid',
      node,
      'v22',
      'v22 isn’t a Node version number. Use just the number, such as 23.2.0.',
    ],
    [
      'versionInUse',
      node,
      '22.11.0',
      'Storefront picks 22.11.0, so it can’t leave the list. Take it off its Toolchains tab first.',
    ],
    // no words of the page's own: the hub's message, which names the running sessions
    ['versionHeld', node, '22.11.0', 'the hub’s words'],
    // a code the row no longer supports (the projects left while the request was out)
    ['toolchainInUse', toolchain('node', [version('22.11.0')]), undefined, 'the hub’s words'],
  ])('%s on %s says %s', (code, row, picked, written) => {
    expect(refusalWords(apiError(code), row, picked)).toBe(written);
  });

  test('a refusal with no code (the connection dropped) reads as the shared failure wording', () => {
    expect(refusalWords(new TypeError('Failed to fetch'), node)).not.toContain('Failed to fetch');
  });

  test('the blocked button says the same thing as the row', () => {
    expect(inUseReason('22.11.0', busy.versions[0]?.usedBy ?? [])).toBe(
      'Storefront and Game server pick 22.11.0, so it can’t leave the list. Take it off their Toolchains tab first.',
    );
  });
});

// Bug: a failed install shows a bare "Failed" with no reason and no next step, or tells the owner
// to retry a failure a retry cannot fix, or names no project that is left without the toolchain.
// Tier: High (the table of install failures).
describe('failureWords', () => {
  const failure = (code: ToolchainFailure['code']): ToolchainFailure => ({
    code,
    message: 'details',
    at: null,
  });
  const go = toolchain('go', []);
  const alone = [{ projectId: 2, name: 'Game server' }];

  test.each([
    ['checksumMismatch', 'Checksum mismatch'],
    ['vendorFailed', 'Download failed'],
    ['noDiskSpace', 'Not enough disk space'],
    ['versionNotFound', 'Version not found'],
    ['unverifiable', 'Could not be checked'],
    ['hostRefused', 'Download refused'],
    ['archiveRefused', 'Archive refused'],
    ['notHubInstall', 'Not installed by the hub'],
    ['installFailed', 'Install failed'],
  ] as const)('%s is titled %s and always says what to do next', (code, title) => {
    const words = failureWords(failure(code), go, []);
    expect(words.title).toBe(title);
    expect(words.advice.length).toBeGreaterThan(20);
  });

  test('the sentence about who is without the toolchain follows the number of projects', () => {
    expect(failureWords(failure('checksumMismatch'), go, alone).advice).toBe(
      'Game server’s sessions have no Go until this installs. Retry downloads it again; if the two checksums differ again, don’t use this version.',
    );
    expect(
      failureWords(failure('noDiskSpace'), go, [...alone, { projectId: 1, name: 'Storefront' }])
        .advice,
    ).toBe(
      'Sessions in Game server and Storefront have no Go until this installs. Free space with Remove files on a version nobody uses, then press Retry.',
    );
  });

  test('a vendor outage tells the owner to try again later, never that the next use retries', () => {
    expect(failureWords(failure('vendorFailed'), go, []).advice).toBe(
      'Retry downloads it again. If go.dev is down, try again later.',
    );
  });
});

// Bug: the Settings sidebar and the header count failures across switched-off toolchains wrongly,
// or the header's link skips a failed version. Tier: Medium (the one count the owner navigates by).
describe('toolchainCounts and failedAnchors', () => {
  const rows = [
    toolchain('node', [
      version('22.11.0', { state: 'installed' }),
      version('20.18.1', { state: 'installed', allowed: false }),
      version('23.2.0'),
    ]),
    toolchain('go', [
      version('1.23.3', { state: 'failed' }),
      version('1.22.9', { state: 'installing' }),
    ]),
  ];

  test('counts installed, installing and failed over every row, and allowed over the list', () => {
    expect(toolchainCounts(rows)).toEqual({ installed: 2, installing: 1, failed: 1, allowed: 4 });
  });

  test('the failed anchors are the versions the header walks, in page order', () => {
    expect(failedAnchors(rows)).toEqual(['go-1.23.3']);
  });
});

// Bug: the Add version dialog sends a version the browser could already refuse, or lets the 21st
// onto a full list. Tier: Medium (the dialog's own checks).
describe('versionProblem', () => {
  test.each([
    ['', 'Type a version number.'],
    ['22.11.0 ', '22.11.0 is already on the list.'],
    ['22/11', 'That isn’t a Node version number. Use just the number, such as 23.2.0.'],
  ])('%j is refused as %s', (typed, written) => {
    expect(versionProblem(typed, ['22.11.0'], 'Node', '23.2.0')).toBe(written);
  });

  test('a version is accepted until the list holds twenty', () => {
    const full = Array.from({ length: 20 }, (_, index) => `1.${index}.0`);
    expect(versionProblem('2.0.0', full.slice(1), 'Node', undefined)).toBeNull();
    expect(versionProblem('2.0.0', full, 'Node', undefined)).toBe(
      'Node allows at most 20 versions. Remove one first.',
    );
  });
});
