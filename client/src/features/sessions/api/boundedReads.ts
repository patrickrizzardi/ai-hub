import type { UseQueryResult } from '@tanstack/react-query';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';

import { useSocketKeptQuery } from '@/lib/socketGate';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { ROOTS_LIMIT, RUNNING_WINDOW_MINUTES } from './boundedCache';
import type { RunningWindow } from './boundedCache';
import { sessionKeys } from './keys';
import type { SessionView } from './types';

const IDS_PER_READ = 100;

let truncationWarned = false;

export const useRunningWindow = (): UseQueryResult<RunningWindow, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: sessionKeys.running,
    queryFn: async () => {
      const window = { truncated: false };
      const rows = await request<Array<SessionView>>(
        'GET',
        `/sessions?running=true&sinceMinutes=${RUNNING_WINDOW_MINUTES}`,
        undefined,
        {
          onResponse: (response) => {
            window.truncated = response.headers.get('X-Sessions-Truncated') === 'true';
          },
        },
      );
      if (window.truncated && !truncationWarned) {
        truncationWarned = true;
        console.warn(
          'The running window holds more sessions than the hub answers: the Running view shows the most recent and the running ones',
        );
      }
      return { rows, truncated: window.truncated };
    },
    ...kept,
  });
};

export const useRootSessions = (): UseQueryResult<Array<SessionView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: sessionKeys.roots,
    queryFn: async () => request('GET', `/sessions?roots=true&limit=${ROOTS_LIMIT}`),
    ...kept,
  });
};

export const useProjectLeads = (
  projectId: number | undefined,
): UseQueryResult<Array<SessionView>, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQuery({
    queryKey: sessionKeys.projectLeads(projectId ?? 0),
    queryFn: async () => request('GET', `/sessions?projectLeads=${projectId}`),
    ...kept,
    enabled: kept.enabled && projectId !== undefined,
  });
};

export interface SessionsByIds {
  readonly data: ReadonlyArray<SessionView> | undefined;
  readonly isError: boolean;
}

const chunksOf = (ids: ReadonlyArray<string>): Array<Array<string>> => {
  const unique = [...new Set(ids)].sort();
  const chunks: Array<Array<string>> = [];
  for (let from = 0; from < unique.length; from += IDS_PER_READ) {
    chunks.push(unique.slice(from, from + IDS_PER_READ));
  }
  return chunks;
};

export const useSessionsByIds = (
  ids: ReadonlyArray<string>,
  { withAncestors = false }: { readonly withAncestors?: boolean } = {},
): SessionsByIds => {
  const request = useRequest();
  const kept = useSocketKeptQuery('inbox');
  return useQueries({
    queries: chunksOf(ids).map((chunk) => ({
      queryKey: sessionKeys.byIdsChunk(withAncestors, chunk),
      queryFn: async () =>
        request<Array<SessionView>>(
          'GET',
          `/sessions?ids=${chunk.join(',')}${withAncestors ? '&ancestors=true' : ''}`,
        ),
      placeholderData: keepPreviousData,
      ...kept,
    })),
    combine: (results): SessionsByIds => {
      const rows = new Map<string, SessionView>();
      for (const result of results) {
        for (const row of result.data ?? []) {
          rows.set(row.id, row);
        }
      }
      const waiting = results.some((result) => result.data === undefined && !result.isError);
      return {
        data: results.length > 0 && waiting ? undefined : [...rows.values()],
        isError: results.some((result) => result.isError),
      };
    },
  });
};
