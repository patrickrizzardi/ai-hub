import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { artifactKeys, swapDetail, swapMark } from './cache';
import type {
  ArtifactDetail,
  ArtifactFramePatch,
  ArtifactMark,
  ArtifactMarkInput,
  ArtifactRow,
} from './types';

/* The Artifacts reads and writes. Paths follow shared/validation/Artifact.ts. */

/** Every unarchived artifact of the owner, newest edit first, with no content (GET /artifacts). */
export const useArtifacts = (): UseQueryResult<Array<ArtifactRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.list,
    queryFn: async () => request('GET', '/artifacts'),
  });
};

/** One artifact at its latest version, with its frames, versions and marks (GET /artifacts/:id). */
export const useArtifact = (id: string): UseQueryResult<ArtifactDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.detail(id),
    queryFn: async () => request<ArtifactDetail>('GET', `/artifacts/${id}`),
    // a missing artifact answers 404 for good: asking again changes nothing
    retry: (count, error) => error.status !== 404 && count < 2,
  });
};

export interface FrameMove {
  readonly frameId: string;
  readonly layout: ArtifactFramePatch;
}

/** The owner's drop of a drag or resize (PATCH …/frames/:frameId); the answer, the full detail, is swapped in. */
export const useMoveFrame = (
  artifactId: string,
): UseMutationResult<ArtifactDetail, ApiError, FrameMove> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ frameId, layout }) =>
      request<ArtifactDetail>('PATCH', `/artifacts/${artifactId}/frames/${frameId}`, layout),
    onSuccess: (detail) => swapDetail(client, detail),
  });
};

/** Saves a mark on one of an artifact's frames (POST /artifacts/:id/marks); the answer is laid into the canvas's marks. */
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
