import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BoardView,
  DependencyGate,
  TaskCreate,
  TaskEventView,
  TaskFields,
  TaskMove,
  TaskView,
} from '@shared/validation/Board';
import type { HubSettingsView } from '@shared/validation/HubSettings';

import type { ApiError } from '../../library/api/http';
import type { BoardScope } from '../logic/state';
import { applyBoardPush, boardKeys, loadBoard } from './cache';
import { BoardConflict, useBoardRequest } from './request';

/* Every board read and write. Paths follow shared/validation/Board.ts. */

const allBoard: BoardScope = { kind: 'all' };

/** One board, read over GET, with the socket's pushes laid over it as they arrive. */
export const useBoard = (scope: BoardScope | null): UseQueryResult<BoardView, ApiError> => {
  const request = useBoardRequest();
  const client = useQueryClient();
  return useQuery({
    queryKey: boardKeys.scope(scope ?? allBoard),
    queryFn: async () => loadBoard(client, scope ?? allBoard, request),
    enabled: scope !== null,
  });
};

/** The status a dependency must reach before a card may start: the hub's setting, `done` by default. */
export const useDependencyGate = (): DependencyGate => {
  const request = useBoardRequest();
  const { data } = useQuery({
    queryKey: boardKeys.gate,
    queryFn: async () => request<HubSettingsView>('GET', '/settings'),
  });
  return data?.taskDependencyGate.value ?? 'done';
};

/** A card's history, oldest first; read when a card opens and again after its status changes. */
export const useHistory = (
  taskId: number | null,
): UseQueryResult<Array<TaskEventView>, ApiError> => {
  const request = useBoardRequest();
  return useQuery({
    queryKey: boardKeys.history(taskId ?? 0),
    queryFn: async () => request('GET', `/tasks/${taskId}/history`),
    enabled: taskId !== null,
  });
};

/** A refused write's fresh row goes into the boards, so the card shows what the hub holds. */
const swapConflict = (client: QueryClient, error: unknown): void => {
  if (error instanceof BoardConflict && 'dependsOn' in error.current) {
    applyBoardPush(client, { kind: 'task', row: error.current });
  }
};

export const useCreateTask = (): UseMutationResult<TaskView, ApiError, TaskCreate> => {
  const request = useBoardRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<TaskView>('POST', '/tasks', body),
    onSuccess: (row) => applyBoardPush(client, { kind: 'task', row }),
  });
};

export interface MoveRequest extends Omit<TaskMove, 'version'> {
  readonly task: TaskView;
  /** A drag shows the card in its new column at once; the answer, or the refusal, settles it. */
  readonly optimistic?: boolean;
}

export const useMoveTask = (): UseMutationResult<
  TaskView,
  ApiError,
  MoveRequest,
  { previous: TaskView }
> => {
  const request = useBoardRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ task, optimistic: _optimistic, ...move }) =>
      request<TaskView>('POST', `/tasks/${task.id}/move`, { version: task.version, ...move }),
    onMutate: ({ task, to, optimistic }) => {
      if (optimistic === true) {
        applyBoardPush(client, { kind: 'task', row: { ...task, status: to } });
      }
      return { previous: task };
    },
    onSuccess: (row) => applyBoardPush(client, { kind: 'task', row }),
    onError: (error, _request, context) => {
      swapConflict(client, error);
      if (!(error instanceof BoardConflict) && context !== undefined) {
        applyBoardPush(client, { kind: 'task', row: context.previous });
      }
    },
  });
};

export interface PatchRequest {
  readonly id: number;
  /** The version the card was edited from. */
  readonly version: number;
  readonly fields: TaskFields;
}

export const usePatchTask = (): UseMutationResult<TaskView, ApiError, PatchRequest> => {
  const request = useBoardRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, version, fields }) =>
      request<TaskView>('PATCH', `/tasks/${id}`, { version, ...fields }),
    onSuccess: (row) => applyBoardPush(client, { kind: 'task', row }),
    onError: (error) => swapConflict(client, error),
  });
};
