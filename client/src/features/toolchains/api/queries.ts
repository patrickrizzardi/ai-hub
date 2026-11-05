import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  ProjectToolchainsInput,
  ProjectToolchainsView,
  ToolchainsView,
  ToolchainVersionAdded,
  ToolchainView,
} from '@shared/validation/Toolchains';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { swapPicks, swapToolchain, toolchainKeys } from './cache';

/*
 * Settings › Toolchains' and a project's Toolchains tab's reads and writes. Paths follow
 * server/transport/http/toolchains.ts. Each write answers with the whole row, swapped into the
 * cache with no refetch; how an install ends arrives later as a pushed row (useToolchainsSocket).
 * A version in a path is its canonical form, URL-encoded (Python's `+` is `%2B`).
 */

/** Every catalog toolchain, with its switch, its versions and their install state. */
export const useToolchainsView = (): UseQueryResult<ToolchainsView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: toolchainKeys.view,
    queryFn: async () => request('GET', '/toolchains'),
  });
};

const versionPath = (toolchain: string, version: string): string =>
  `/toolchains/${toolchain}/versions/${encodeURIComponent(version)}`;

/**
 * Switches a toolchain on or off. Switching off one that projects pick is refused with 409
 * (`toolchainInUse`).
 */
export const useSetEnabled = (
  toolchain: string,
): UseMutationResult<ToolchainView, ApiError, boolean> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (enabled) =>
      request<ToolchainView>('PATCH', `/toolchains/${toolchain}`, { enabled }),
    onSuccess: (row) => {
      swapToolchain(client, row);
    },
  });
};

/**
 * Adds a version to the allowed list after the hub looks it up at its vendor: 400 `versionNotFound`
 * when the vendor has no such version (nothing saved), 409 `versionAlreadyAllowed` or
 * `tooManyVersions`. The answer carries the lookup: `verified` false means the vendor could not be
 * asked and the version was saved unchecked.
 */
export const useAddVersion = (
  toolchain: string,
): UseMutationResult<ToolchainVersionAdded, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (version) =>
      request<ToolchainVersionAdded>('POST', `/toolchains/${toolchain}/versions`, { version }),
    onSuccess: ({ checked: _checked, ...row }) => {
      swapToolchain(client, row);
    },
  });
};

/** One action on one version: its row answers, and an install's end arrives as a push. */
const useVersionAction = (
  toolchain: string,
  version: string,
  method: 'POST' | 'DELETE',
  suffix: string,
): UseMutationResult<ToolchainView, ApiError, void> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      request<ToolchainView>(method, `${versionPath(toolchain, version)}${suffix}`),
    onSuccess: (row) => {
      swapToolchain(client, row);
    },
  });
};

/** Takes a version off the allowed list; its files stay. 409 `versionInUse` while a project picks it. */
export const useRemoveVersion = (
  toolchain: string,
  version: string,
): UseMutationResult<ToolchainView, ApiError, void> =>
  useVersionAction(toolchain, version, 'DELETE', '');

/** Installs a version now, or retries a failed install: answers once it has begun (202). */
export const useInstallVersion = (
  toolchain: string,
  version: string,
): UseMutationResult<ToolchainView, ApiError, void> =>
  useVersionAction(toolchain, version, 'POST', '/install');

/** Deletes a version's install from the cache; 409 while it installs or a running session holds it. */
export const useRemoveFiles = (
  toolchain: string,
  version: string,
): UseMutationResult<ToolchainView, ApiError, void> =>
  useVersionAction(toolchain, version, 'DELETE', '/files');

/** The versions a project picks. */
export const useProjectPicks = (
  projectId: number,
): UseQueryResult<ProjectToolchainsView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: toolchainKeys.picks(projectId),
    queryFn: async () => request('GET', `/projects/${projectId}/toolchains`),
  });
};

/** Replaces the project's picks with the whole list; 409 for a pick the settings do not allow. */
export const useSavePicks = (
  projectId: number,
): UseMutationResult<ProjectToolchainsView, ApiError, ProjectToolchainsInput> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input) =>
      request<ProjectToolchainsView>('PUT', `/projects/${projectId}/toolchains`, input),
    onSuccess: (view) => {
      swapPicks(client, view);
    },
  });
};
