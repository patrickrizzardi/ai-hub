import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseMutationResult,
  UseQueryResult,
} from '@tanstack/react-query';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  HostCommandPage,
  HostCommandShow,
  HostCommandView,
} from '@shared/validation/HostCommand';
import type {
  ServerCreate,
  ServerKeyInput,
  ServerPatch,
  SshSettingsView,
} from '@shared/validation/Server';
import type { SshUntil } from '@shared/validation/SshAccess';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import {
  dropServer,
  hostKeys,
  serverRowOf,
  swapServer,
  swapSshAccess,
  swapSshSettings,
} from './cache';
import type {
  HostKeyConfirmResult,
  HostKeyOffer,
  KeySetResult,
  ServerRow,
  SshAccess,
  SshAccessLevel,
  SshAccessLive,
} from './types';

/*
 * Every server-access read and write. Paths follow server/transport/http/servers.ts, host.ts and the
 * per-agent ssh-access routes. Each write answers the whole row, swapped into the cache with no
 * refetch; a command's begin and end arrive as pushed rows (useHostAccessSocket). The private key
 * goes out in one body and never comes back: every answer is a view with only its fingerprint.
 */

/** How many log rows one page reads. */
export const COMMAND_PAGE_SIZE = 50;

export const useServers = (): UseQueryResult<Array<ServerRow>, ApiError> => {
  const request = useRequest();
  return useQuery({ queryKey: hostKeys.servers, queryFn: async () => request('GET', '/servers') });
};

export const useSshSettings = (): UseQueryResult<SshSettingsView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostKeys.settings,
    queryFn: async () => request('GET', '/server-settings'),
  });
};

/** Turns the user's SSH switch on or off. */
export const useSetSshEnabled = (): UseMutationResult<SshSettingsView, ApiError, boolean> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (sshEnabled) =>
      request<SshSettingsView>('PATCH', '/server-settings', { sshEnabled }),
    onSuccess: (settings) => swapSshSettings(client, settings),
  });
};

export const useCreateServer = (): UseMutationResult<
  ServerRow,
  ApiError,
  Pick<ServerCreate, 'name' | 'host' | 'port' | 'sshUser'>
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<ServerRow>('POST', '/servers', body),
    onSuccess: (server) => swapServer(client, server),
  });
};

/** Changes a server's fields. A new host, port or user clears its confirmed host key (the hub does that). */
export const useUpdateServer = (): UseMutationResult<
  ServerRow,
  ApiError,
  { readonly id: number; readonly body: ServerPatch }
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<ServerRow>('PATCH', `/servers/${id}`, body),
    onSuccess: (server) => swapServer(client, server),
  });
};

export const useDeleteServer = (): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<undefined>('DELETE', `/servers/${id}`),
    onSuccess: (_none, id) => dropServer(client, id),
  });
};

/**
 * Sets or replaces a server's private key and connects: the one call both Settings › Toolchains ›
 * SSH and Settings › Secrets › Server access send. The key is saved first; the answer then holds
 * the login (host key confirmed) or the host key to confirm, and a failed login is an answer, not
 * an error. `gcTime: 0` so the finished mutation, whose variables hold the key text, leaves memory
 * when the dialog that made it unmounts (as the secrets do).
 */
export const useSetServerKey = (): UseMutationResult<
  KeySetResult,
  ApiError,
  { readonly id: number } & ServerKeyInput
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, privateKey }) =>
      request<KeySetResult>('PUT', `/servers/${id}/key`, { privateKey }),
    onSuccess: (result) => swapServer(client, serverRowOf(result)),
    gcTime: 0,
  });
};

/** Asks the server for its host key. The hub pins nothing; the user compares it, then confirms. */
export const useFetchHostKey = (
  id: number,
): UseMutationResult<HostKeyOffer, ApiError, undefined> => {
  const request = useRequest();
  return useMutation({
    mutationFn: async () => request<HostKeyOffer>('POST', `/servers/${id}/host-key/fetch`),
  });
};

/**
 * Pins the host key the user compared, then logs in once (the answer's `connection`); 409
 * `hostKeyMismatch` when it changed since the fetch.
 */
export const useConfirmHostKey = (
  id: number,
): UseMutationResult<HostKeyConfirmResult, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (fingerprint) =>
      request<HostKeyConfirmResult>('POST', `/servers/${id}/host-key/confirm`, { fingerprint }),
    onSuccess: (result) => swapServer(client, serverRowOf(result)),
  });
};

/** Marks the at-your-own-risk box as read for one server (stamps its `riskAcknowledgedAt`). */
export const useAcknowledgeRisk = (
  id: number,
): UseMutationResult<ServerRow, ApiError, undefined> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      request<ServerRow>('PATCH', `/servers/${id}`, { riskAcknowledged: true }),
    onSuccess: (server) => swapServer(client, server),
  });
};

/** The command log, newest first, 50 a page; older pages are read with `fetchNextPage`. */
export const useHostCommands = (
  show: HostCommandShow,
): UseInfiniteQueryResult<InfiniteData<HostCommandPage, number | null>, ApiError> => {
  const request = useRequest();
  return useInfiniteQuery({
    queryKey: hostKeys.commandsShown(show),
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const query = new URLSearchParams({ limit: String(COMMAND_PAGE_SIZE), show });
      if (pageParam !== null) {
        query.set('before', String(pageParam));
      }
      return request<HostCommandPage>('GET', `/host/commands?${query.toString()}`);
    },
    getNextPageParam: (page) => page.nextBefore,
  });
};

/** One command with its scrubbed output, read when its row is opened. */
export const useHostCommand = (id: number): UseQueryResult<HostCommandView, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostKeys.command(id),
    queryFn: async () => request('GET', `/host/commands/${id}`),
  });
};

/** An agent's live ssh grants: the base (shown on its Tools tab) and the layer (#371). */
export const useSshAccess = (agentId: number): UseQueryResult<SshAccessLive, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostKeys.access(agentId),
    queryFn: async () => request('GET', `/agents/${agentId}/ssh-access`),
  });
};

/** What a base grant is: its level, and how long it lasts (`until`: hours, no limit, a card or a plan). */
export interface SshGrantChoice {
  readonly level: SshAccessLevel;
  readonly until: SshUntil;
}

/**
 * Grants the agent ssh at `level` until `until`; replaces a live base, so a flip of the level is one
 * more call here with the other level and the same `until` (an hours timer restarts). The hub answers
 * 404 for a card or plan that is not the user's and 409 for one already done or cancelled.
 */
export const useGrantSshAccess = (
  agentId: number,
): UseMutationResult<SshAccess, ApiError, SshGrantChoice> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (choice) =>
      request<SshAccess>('PUT', `/agents/${agentId}/ssh-access`, {
        level: choice.level,
        until: choice.until,
      }),
    onSuccess: (access) => swapSshAccess(client, access),
  });
};

/** Revokes the agent's base grant at once; a running command is interrupted by the hub. */
export const useRevokeSshAccess = (
  agentId: number,
): UseMutationResult<SshAccess, ApiError, undefined> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => request<SshAccess>('DELETE', `/agents/${agentId}/ssh-access`),
    onSuccess: (access) => swapSshAccess(client, access),
  });
};
