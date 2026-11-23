import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { artifactKeys, swapMark } from './cache';
import type { ArtifactDetail, ArtifactMark, ArtifactMarkInput, ArtifactRow } from './types';

/* The Artifacts reads and writes. Paths follow server/transport/http/artifacts.ts. */

/** Every artifact of the owner, newest edit first, with no content (GET /artifacts). */
export const useArtifacts = (): UseQueryResult<Array<ArtifactRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.list,
    queryFn: async () => request('GET', '/artifacts'),
  });
};

/** One artifact at its latest version, with its versions and marks (GET /artifacts/:id). */
export const useArtifact = (id: string): UseQueryResult<ArtifactDetail, ApiError> => {
  const request = useRequest();
  return useQuery(artifactDetailOptions(request, id));
};

/**
 * The read of one artifact's detail, shared by the viewer and by a board, which reads every frame's
 * at once for its content and its marks.
 */
export const artifactDetailOptions = (
  request: ReturnType<typeof useRequest>,
  id: string,
): {
  queryKey: ReturnType<typeof artifactKeys.detail>;
  queryFn: () => Promise<ArtifactDetail>;
  retry: (count: number, error: ApiError) => boolean;
} => ({
  queryKey: artifactKeys.detail(id),
  queryFn: async () => request<ArtifactDetail>('GET', `/artifacts/${id}`),
  // a missing artifact answers 404 for good: asking again changes nothing
  retry: (count, error) => error.status !== 404 && count < 2,
});

/** Saves a mark on an artifact (POST /artifacts/:id/marks); the answer is laid into the viewer's marks. */
export const useAddMark = (
  artifactId: string,
): UseMutationResult<ArtifactMark, ApiError, ArtifactMarkInput> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) =>
      request<ArtifactMark>('POST', `/artifacts/${artifactId}/marks`, body),
    onSuccess: (mark) => swapMark(client, mark),
  });
};
