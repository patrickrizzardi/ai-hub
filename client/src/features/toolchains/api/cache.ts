import type { QueryClient } from '@tanstack/react-query';

import type {
  ProjectToolchainsView,
  ToolchainsView,
  ToolchainView,
} from '@shared/validation/Toolchains';

import { isSameOrLater } from '../../library/api/cache';

/** Every key the toolchains screens cache under; one place, so a swap and a fetch never disagree. */
export const toolchainKeys = {
  all: ['toolchains'] as const,
  /** Every catalog toolchain with its versions and the disk total (GET /toolchains). */
  view: ['toolchains', 'view'] as const,
  /** One project's picks (GET /projects/:id/toolchains). */
  picks: (projectId: number) => ['toolchains', 'picks', projectId] as const,
};

/**
 * One toolchain's row, answered by a write or pushed, swapped into the list where it stands. Only
 * the settings carry a time, so a row dated the same as the held one replaces it, which is what
 * lets an install's end land on its version; a row from before the held one changes nothing.
 */
export const swapToolchain = (client: QueryClient, row: ToolchainView): void => {
  client.setQueryData<ToolchainsView>(toolchainKeys.view, (held) => {
    if (held === undefined) {
      return undefined;
    }
    return {
      ...held,
      toolchains: held.toolchains.map((toolchain) => {
        if (toolchain.toolchain !== row.toolchain) {
          return toolchain;
        }
        const newer =
          toolchain.updatedAt === null ||
          row.updatedAt === null ||
          isSameOrLater({ updatedAt: toolchain.updatedAt }, { updatedAt: row.updatedAt });
        return newer ? row : toolchain;
      }),
    };
  });
};

/** A project's picks as the hub answered or pushed them. */
export const swapPicks = (client: QueryClient, view: ProjectToolchainsView): void => {
  client.setQueryData<ProjectToolchainsView>(toolchainKeys.picks(view.projectId), view);
};
