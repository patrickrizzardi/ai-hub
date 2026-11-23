import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { boardKeys, swapBoard } from './boardCache';
import type { ArtifactBoard, BoardRow, PartialPlacement } from './boardTypes';

/* The boards' reads and writes. Paths follow server/transport/http/artifactBoards.ts. */

/** Every board of the owner, newest edit first, with its frame count (GET /artifact-boards). */
export const useBoards = (): UseQueryResult<Array<BoardRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: boardKeys.list,
    queryFn: async () => request('GET', '/artifact-boards'),
  });
};

/** One board with its frames (GET /artifact-boards/:id). */
export const useBoard = (id: string): UseQueryResult<ArtifactBoard, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: boardKeys.detail(id),
    queryFn: async () => request('GET', `/artifact-boards/${id}`),
    // a missing board answers 404 for good: asking again changes nothing
    retry: (count, error) => error.status !== 404 && count < 2,
  });
};

export interface FrameMove {
  readonly artifactId: string;
  readonly placement: PartialPlacement;
}

/** Chief's drop of a drag or resize (PATCH …/frames/:artifactId); the answer, the full board, is swapped in. */
export const useMoveFrame = (
  boardId: string,
): UseMutationResult<ArtifactBoard, ApiError, FrameMove> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ artifactId, placement }) =>
      request<ArtifactBoard>(
        'PATCH',
        `/artifact-boards/${boardId}/frames/${artifactId}`,
        placement,
      ),
    onSuccess: (board) => swapBoard(client, board),
  });
};
