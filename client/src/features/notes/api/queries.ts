import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { loadNotes, notesKeys, swapNote } from './cache';
import type { BudgetRow, Note, NoteCreateBody, NoteUpdateBody, ProjectBudget } from './types';

/* The Notes page's reads and writes. Paths follow server/transport/http/notes.ts. */

/** Every note, live and archived; pushes keep it current (useLibrarySocket). */
export const useNotes = (): UseQueryResult<Array<Note>, ApiError> => {
  const request = useRequest();
  const client = useQueryClient();
  return useQuery({ queryKey: notesKeys.list, queryFn: async () => loadNotes(client, request) });
};

/** Every agent's always-on use in every project (GET /notes/budget/overview). */
export const useBudgetOverview = (): UseQueryResult<Array<BudgetRow>, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: notesKeys.budget,
    queryFn: async () => request('GET', '/notes/budget/overview'),
  });
};

export interface ProjectBudgetChange {
  readonly projectId: number;
  /** The project's own budget, or null to remove it so the hub-wide budget applies again. */
  readonly tokens: number | null;
}

/**
 * Sets or removes one project's own budget (PUT /notes/budget/projects/:projectId). The overview
 * holds every use against it, so it is read again once the hub has taken the change.
 */
export const useProjectBudget = (): UseMutationResult<
  ProjectBudget,
  ApiError,
  ProjectBudgetChange
> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, tokens }) =>
      request<ProjectBudget>('PUT', `/notes/budget/projects/${projectId}`, { tokens }),
    onSuccess: async () => client.invalidateQueries({ queryKey: notesKeys.budget }),
  });
};

/** Makes a note for an agent the owner picked (POST /notes); the answer is laid over the list. */
export const useCreateNote = (): UseMutationResult<Note, ApiError, NoteCreateBody> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body) => request<Note>('POST', '/notes', body),
    onSuccess: (note) => swapNote(client, note),
  });
};

export interface NoteSave {
  readonly id: number;
  readonly body: NoteUpdateBody;
}

/**
 * Replaces a note's text, sharing, trigger and expiry (PUT /notes/:id) from the version the owner
 * read. A 409 carries the note as it is now; the form reads it off the error (`noteConflict`) to
 * show what changed, and the list takes it too, being the latest answer the hub gave.
 */
export const useSaveNote = (): UseMutationResult<Note, ApiError, NoteSave> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }) => request<Note>('PUT', `/notes/${id}`, body),
    onSuccess: (note) => swapNote(client, note),
    onError: (error) => {
      const current = noteConflict(error);
      if (current !== null) {
        swapNote(client, current);
      }
    },
  });
};

/** Archives (POST /notes/:id/archive) or restores (POST /notes/:id/restore) one note. */
export const useMoveNote = (
  to: 'archive' | 'restore',
): UseMutationResult<Note, ApiError, number> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id) => request<Note>('POST', `/notes/${id}/${to}`),
    onSuccess: (note) => swapNote(client, note),
  });
};

const isNote = (value: unknown): value is Note =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'number' &&
  'version' in value &&
  typeof value.version === 'number' &&
  'title' in value &&
  typeof value.title === 'string' &&
  'readWhen' in value &&
  typeof value.readWhen === 'string' &&
  'body' in value &&
  typeof value.body === 'string' &&
  'roleIds' in value &&
  Array.isArray(value.roleIds);

/**
 * The note as the hub holds it now, off a 409 `{ error, current }`; null for any other failure,
 * or an answer whose `current` is not a note.
 */
export const noteConflict = (error: unknown): Note | null => {
  if (!(error instanceof Error) || !('status' in error) || error.status !== 409) {
    return null;
  }
  const body = 'body' in error ? error.body : null;
  return typeof body === 'object' && body !== null && 'current' in body && isNote(body.current)
    ? body.current
    : null;
};
