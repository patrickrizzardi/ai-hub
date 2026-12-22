import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { artifactKeys, sessionArtifactKeys, swapMark } from './cache';
import type {
  ArtifactDetail,
  ArtifactMark,
  ArtifactMarkInput,
  ArtifactRow,
  MarkShape,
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

/** One project's unarchived artifacts, newest edit first (GET /artifacts?projectId=<id>); the Projects page's Artifacts tab. */
export const useProjectArtifacts = (
  projectId: number,
): UseQueryResult<Array<ArtifactRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.ofProject(projectId),
    queryFn: async () => request('GET', `/artifacts?projectId=${projectId}`),
  });
};

/**
 * The unarchived artifacts a session and every session below it (and its hand-off chain) made,
 * newest edit first (GET /sessions/:id/artifacts); the session header's Artifacts button.
 */
export const useSessionArtifacts = (
  sessionId: string,
): UseQueryResult<Array<ArtifactRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: sessionArtifactKeys.ofSession(sessionId),
    queryFn: async () => request<Array<ArtifactRow>>('GET', `/sessions/${sessionId}/artifacts`),
    // a live push appends: keep the newest edit first
    select: (rows) => [...rows].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    refetchOnWindowFocus: false,
  });
};

/** One artifact at its latest version, with its frames, versions and marks (GET /artifacts/:id). */
export const useArtifact = (id: string | null): UseQueryResult<ArtifactDetail, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: artifactKeys.detail(id ?? ''),
    enabled: id !== null,
    queryFn: async () => request<ArtifactDetail>('GET', `/artifacts/${id ?? ''}`),
    // a missing artifact answers 404 for good: asking again changes nothing
    retry: (count, error) => error.status !== 404 && count < 2,
  });
};

/** Saves a mark on one of an artifact's frames (POST /artifacts/:id/marks); the answer is laid into the open artifact's marks. */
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

export interface MarkEdit {
  readonly markId: number;
  readonly comment?: string;
  readonly shape?: MarkShape;
}

export const useEditMark = (
  artifactId: string,
): UseMutationResult<ArtifactMark, ApiError, MarkEdit> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ markId, ...body }) =>
      request<ArtifactMark>('PATCH', `/artifacts/${artifactId}/marks/${markId}`, body),
    onSuccess: (mark) => swapMark(client, mark),
  });
};

export const useDeleteMark = (
  artifactId: string,
): UseMutationResult<ArtifactMark, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (markId) =>
      request<ArtifactMark>('DELETE', `/artifacts/${artifactId}/marks/${markId}`),
    onSuccess: (mark) => swapMark(client, mark),
  });
};

export const useUndeleteMark = (
  artifactId: string,
): UseMutationResult<ArtifactMark, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (markId) =>
      request<ArtifactMark>('POST', `/artifacts/${artifactId}/marks/${markId}/undelete`),
    onSuccess: (mark) => swapMark(client, mark),
  });
};
