import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import type {
  ProjectMissingToolchainsView,
  ProjectToolchainsInput,
  ProjectToolchainsView,
  ToolchainsView,
  ToolchainVersionAdded,
  ToolchainVersionCheck,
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
 * Whether a version is at its vendor, as the Add version dialog asks before anything is saved
 * (the add looks it up again and stays the authority); null asks nothing. Each version is its own
 * query, so an answer for a version the owner has typed past lands under that version and never
 * shows for the one in the field. The hub refuses what an add would refuse before its lookup: 400
 * `versionInvalid`, 409 `versionAlreadyAllowed` or `tooManyVersions`.
 */
export const useVersionCheck = (
  toolchain: string,
  version: string | null,
): UseQueryResult<ToolchainVersionCheck, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: [...toolchainKeys.all, 'versionCheck', toolchain, version],
    queryFn: async () =>
      request<ToolchainVersionCheck>('POST', `/toolchains/${toolchain}/check-version`, {
        version,
      }),
    enabled: version !== null,
    // the hub keeps a found version 10 minutes and a missing one 1; asking again sooner learns nothing
    staleTime: 60_000,
    retry: false,
  });
};

/**
 * Adds a version to the allowed list after the hub looks it up at its vendor: 400 `versionNotFound`
 * when the vendor has no such version (nothing saved), 409 `versionAlreadyAllowed` or
 * `tooManyVersions`. A vendor that could not be asked saves the version unchecked, and its first
 * install says whether it exists.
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

/**
 * The toolchains the project's repo needs and has not attached (GET /projects/:id/toolchains/missing).
 * It is a warning, not a page: a repo the hub cannot read (409 `repoUnreadable`) is logged and shows
 * nothing, and is not retried. `enabled` false asks nothing (a project with no checkout yet). A push
 * of the project's picks reads it again (useToolchainsSocket).
 */
export const useMissingToolchains = (
  projectId: number,
  enabled: boolean,
): UseQueryResult<ProjectMissingToolchainsView, ApiError> => {
  const request = useRequest();
  const query = useQuery<ProjectMissingToolchainsView, ApiError>({
    queryKey: toolchainKeys.missing(projectId),
    queryFn: async () =>
      request<ProjectMissingToolchainsView>('GET', `/projects/${projectId}/toolchains/missing`),
    enabled,
    retry: false,
  });
  const { error } = query;
  useEffect(() => {
    if (error !== null) {
      console.error(`Could not read the toolchains project ${projectId} needs`, error);
    }
  }, [error, projectId]);
  return query;
};
