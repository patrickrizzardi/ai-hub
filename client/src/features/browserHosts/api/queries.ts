import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { BrowserAllowedHostView } from '@shared/validation/BrowserAllowedHost';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';

const hostsKey = (projectId: number) => ['browserHosts', projectId] as const;

const hostsPath = (projectId: number): string => `/projects/${projectId}/browser-hosts`;

export const useBrowserHosts = (
  projectId: number,
): UseQueryResult<Array<BrowserAllowedHostView>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: hostsKey(projectId),
    queryFn: async () => request<Array<BrowserAllowedHostView>>('GET', hostsPath(projectId)),
  });
};

export const useAddBrowserHost = (
  projectId: number,
): UseMutationResult<BrowserAllowedHostView, ApiError, string> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (host) =>
      request<BrowserAllowedHostView>('POST', hostsPath(projectId), { host }),
    onSuccess: (row) => {
      client.setQueryData<Array<BrowserAllowedHostView>>(hostsKey(projectId), (held) => [
        ...(held ?? []),
        row,
      ]);
    },
  });
};

export const useUpdateBrowserHost = (
  projectId: number,
): UseMutationResult<BrowserAllowedHostView, ApiError, { hostId: number; host: string }> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ hostId, host }) =>
      request<BrowserAllowedHostView>('PUT', `${hostsPath(projectId)}/${hostId}`, { host }),
    onSuccess: (row) => {
      client.setQueryData<Array<BrowserAllowedHostView>>(hostsKey(projectId), (held) =>
        (held ?? []).map((existing) => (existing.id === row.id ? row : existing)),
      );
    },
  });
};

export const useDeleteBrowserHost = (
  projectId: number,
): UseMutationResult<undefined, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (hostId) => request<undefined>('DELETE', `${hostsPath(projectId)}/${hostId}`),
    onSuccess: (_nothing, hostId) => {
      client.setQueryData<Array<BrowserAllowedHostView>>(hostsKey(projectId), (held) =>
        (held ?? []).filter((existing) => existing.id !== hostId),
      );
    },
  });
};
