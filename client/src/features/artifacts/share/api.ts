import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ArtifactShareView } from '@shared/validation/ArtifactShare';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { Wire } from '../../library/api/types';
import { artifactKeys, refreshArtifactLists } from '../api/cache';
import type { ShareCreateBody, SharePatchBody } from './logic/draft';

export type ArtifactShare = Wire<ArtifactShareView>;

export const useArtifactShares = (
  artifactId: string,
): UseQueryResult<Array<ArtifactShare>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.shares(artifactId),
    queryFn: async () => request<Array<ArtifactShare>>('GET', `/artifacts/${artifactId}/shares`),
  });
};

export const currentShareOf = (
  shares: ReadonlyArray<ArtifactShare> | undefined,
): ArtifactShare | null =>
  shares?.find((share) => share.status === 'active') ??
  shares?.find((share) => share.status === 'expired') ??
  null;

const laidShare = (
  held: ReadonlyArray<ArtifactShare> | undefined,
  share: ArtifactShare,
): Array<ArtifactShare> | undefined => {
  if (held === undefined) return undefined;
  if (!held.some((item) => item.id === share.id)) return [share, ...held];
  return held.map((item) => (item.id === share.id ? share : item));
};

const useSwapShare = (artifactId: string): ((share: ArtifactShare) => void) => {
  const client = useQueryClient();
  return (share) => {
    client.setQueryData<Array<ArtifactShare>>(artifactKeys.shares(artifactId), (held) =>
      laidShare(held, share),
    );
    refreshArtifactLists(client);
  };
};

export const useCreateShare = (
  artifactId: string,
): UseMutationResult<ArtifactShare, ApiError, ShareCreateBody> => {
  const request = useRequest();
  const swap = useSwapShare(artifactId);
  return useMutation({
    mutationFn: async (body) =>
      request<ArtifactShare>('POST', `/artifacts/${artifactId}/shares`, body),
    onSuccess: swap,
  });
};

export const usePatchShare = (
  artifactId: string,
  shareId: string,
): UseMutationResult<ArtifactShare, ApiError, SharePatchBody> => {
  const request = useRequest();
  const swap = useSwapShare(artifactId);
  return useMutation({
    mutationFn: async (body) =>
      request<ArtifactShare>('PATCH', `/artifacts/${artifactId}/shares/${shareId}`, body),
    onSuccess: swap,
  });
};

export const useRevokeShare = (
  artifactId: string,
  shareId: string,
): UseMutationResult<ArtifactShare, ApiError, void> => {
  const request = useRequest();
  const swap = useSwapShare(artifactId);
  return useMutation({
    mutationFn: async () =>
      request<ArtifactShare>('DELETE', `/artifacts/${artifactId}/shares/${shareId}`),
    onSuccess: swap,
  });
};

export const useRepublishShare = (
  artifactId: string,
  shareId: string,
): UseMutationResult<ArtifactShare, ApiError, void> => {
  const request = useRequest();
  const swap = useSwapShare(artifactId);
  return useMutation({
    mutationFn: async () =>
      request<ArtifactShare>('POST', `/artifacts/${artifactId}/shares/${shareId}/republish`),
    onSuccess: swap,
  });
};
