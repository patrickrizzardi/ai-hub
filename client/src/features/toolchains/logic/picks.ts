import type { ProjectToolchainsView, ToolchainPick } from '@shared/validation/Toolchains';

/*
 * A project's picks as the Toolchains tab edits them. The hub replaces the whole list on each save
 * and orders it itself (catalog order, then when each was picked), so a tick adds to the list and an
 * untick takes out of it.
 */

export const isPicked = (
  picks: ReadonlyArray<ToolchainPick>,
  toolchain: string,
  version: string,
): boolean => picks.some((pick) => pick.toolchain === toolchain && pick.version === version);

/** The list after `version` of `toolchain` is ticked or unticked. */
const withPick = (
  picks: ProjectToolchainsView['picks'],
  toolchain: string,
  version: string,
  ticked: boolean,
): Array<ToolchainPick> => {
  const rest = picks.filter((pick) => !(pick.toolchain === toolchain && pick.version === version));
  return ticked ? [...rest, { toolchain, version }] : rest;
};

/** How many versions of one toolchain are ticked. */
export const pickedOf = (picks: ReadonlyArray<ToolchainPick>, toolchain: string): number =>
  picks.filter((pick) => pick.toolchain === toolchain).length;

export interface PickEdit {
  readonly toolchain: string;
  readonly version: string;
  readonly ticked: boolean;
}

export const withEdits = (
  picks: ProjectToolchainsView['picks'],
  edits: ReadonlyArray<PickEdit>,
): Array<ToolchainPick> =>
  edits.reduce(
    (list, edit) => withPick(list, edit.toolchain, edit.version, edit.ticked),
    [...picks],
  );
