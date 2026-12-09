import type { UseQueryOptions, UseQueryResult } from '@tanstack/react-query';
import { queryOptions, useQueries, useQuery } from '@tanstack/react-query';

import type { ProjectPulls } from '@shared/validation/PullList';

import type { ApiError, Request } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import type { Project } from '../../library/api/types';

export const PULL_LIST_STALE_MS = 60_000;

export const pullListKeys = {
  // every project's list, and every pull request's stored verdicts (queries.ts doorVerdictKeys)
  all: ['library', 'pulls'] as const,
  ofProject: (projectId: number) => ['library', 'pulls', projectId, 'list'] as const,
};

const projectPullsOptions = (
  request: Request,
  projectId: number,
): UseQueryOptions<ProjectPulls, ApiError> =>
  queryOptions<ProjectPulls, ApiError>({
    queryKey: pullListKeys.ofProject(projectId),
    staleTime: PULL_LIST_STALE_MS,
    queryFn: async () => request<ProjectPulls>('GET', `/projects/${projectId}/pulls`),
  });

export const useProjectPulls = (projectId: number): UseQueryResult<ProjectPulls, ApiError> => {
  const request = useRequest();
  return useQuery(projectPullsOptions(request, projectId));
};

export const useAllProjectPulls = (
  projects: ReadonlyArray<Project>,
): Array<UseQueryResult<ProjectPulls, ApiError>> => {
  const request = useRequest();
  return useQueries({
    queries: projects.map((project) => projectPullsOptions(request, project.id)),
  });
};
