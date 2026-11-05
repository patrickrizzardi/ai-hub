import type { ToolchainView, ToolchainVersionView } from '@shared/validation/Toolchains';

import { catalogText } from './catalogText';

/*
 * What the page's header, its disk panel and the Settings sidebar count across the catalog. The
 * hub sends each toolchain's row and, on every load, a total; rows pushed later carry no total, so
 * the total is always summed from the rows on screen.
 */

export interface ToolchainCounts {
  readonly installed: number;
  readonly installing: number;
  readonly failed: number;
  /** Versions on an allowed list, switched-off toolchains included. */
  readonly allowed: number;
}

export const toolchainCounts = (toolchains: ReadonlyArray<ToolchainView>): ToolchainCounts => {
  const versions = toolchains.flatMap((toolchain) => toolchain.versions);
  const count = (state: ToolchainVersionView['state']): number =>
    versions.filter((version) => version.state === state).length;
  return {
    installed: count('installed'),
    installing: count('installing'),
    failed: count('failed'),
    allowed: versions.filter((version) => version.allowed).length,
  };
};

/** A toolchain's installed size, summed from its versions. */
export const toolchainBytes = (toolchain: ToolchainView): number =>
  toolchain.versions.reduce((sum, version) => sum + (version.diskBytes ?? 0), 0);

export const diskTotal = (toolchains: ReadonlyArray<ToolchainView>): number =>
  toolchains.reduce((sum, toolchain) => sum + toolchainBytes(toolchain), 0);

/** The toolchains that hold anything on disk, each with its size, in catalog order. */
export const diskSplit = (
  toolchains: ReadonlyArray<ToolchainView>,
): Array<{ readonly toolchain: string; readonly name: string; readonly bytes: number }> =>
  toolchains
    .map((toolchain) => ({
      toolchain: toolchain.toolchain,
      name: catalogText(toolchain).name,
      bytes: toolchainBytes(toolchain),
    }))
    .filter(({ bytes }) => bytes > 0);

/** The address a version's row answers to: `#go-1.23.3`, as the header's failed count links it. */
export const versionAnchor = (toolchain: string, version: string): string =>
  `${toolchain}-${version}`;

/** Every failed version's anchor, in the order the page lists them. */
export const failedAnchors = (toolchains: ReadonlyArray<ToolchainView>): Array<string> =>
  toolchains.flatMap((toolchain) =>
    toolchain.versions
      .filter((version) => version.state === 'failed')
      .map((version) => versionAnchor(toolchain.toolchain, version.version)),
  );
