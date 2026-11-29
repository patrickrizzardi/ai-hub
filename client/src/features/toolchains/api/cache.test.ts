import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import type { ToolchainsView, ToolchainView } from '@shared/validation/Toolchains';

import { toolchainOf, versionOf } from '../testServer';

import { swapToolchain, toolchainKeys } from './cache';

const goRow = (state: 'installing' | 'failed', installRevision: number): ToolchainView => ({
  ...toolchainOf({
    toolchain: 'go',
    label: 'Go',
    vendor: 'go.dev',
    versions: [versionOf('1.23.3', { state })],
  }),
  installRevision,
});

const heldState = (client: QueryClient): ToolchainView['versions'][number]['state'] | undefined =>
  client
    .getQueryData<ToolchainsView>(toolchainKeys.view)
    ?.toolchains.find(({ toolchain }) => toolchain === 'go')?.versions[0]?.state;

// Bug: an install's "installing" answer lands after the push that said the install failed, and
// both rows carry the same settings time (installs do not move it), so the page showed a failed
// install as installing forever. Tier: Medium (a cache contract).
test('swapToolchain: an installing row older than the held failed row leaves it failed', () => {
  const client = new QueryClient();
  const failed = goRow('failed', 1_000_005);
  client.setQueryData<ToolchainsView>(toolchainKeys.view, {
    toolchains: [goRow('installing', 1_000_004)],
    diskBytes: 0,
    imageTools: [],
  });

  swapToolchain(client, failed);
  expect(heldState(client)).toBe('failed');

  swapToolchain(client, goRow('installing', 1_000_004));
  expect(heldState(client)).toBe('failed');

  swapToolchain(client, goRow('installing', 1_000_006));
  expect(heldState(client)).toBe('installing');
});
