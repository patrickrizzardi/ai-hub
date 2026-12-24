import type { UseQueryResult } from '@tanstack/react-query';

import type { ProjectPulls } from '@shared/validation/PullList';

import type { ApiError } from '../../library/api/http';
import type { Project } from '../../library/api/types';
import type { ListedPull } from './pullListModel';

export type ProjectLoad =
  | { readonly kind: 'loading'; readonly project: Project }
  | { readonly kind: 'failed'; readonly project: Project; readonly message: string }
  | { readonly kind: 'noGithub'; readonly project: Project }
  | {
      readonly kind: 'ok';
      readonly project: Project;
      readonly closedTruncated: boolean;
      readonly syncedAt: string | null;
      readonly syncFailing: boolean;
      readonly listed: Array<ListedPull>;
    };

export const loadOf = (
  project: Project,
  query: Pick<UseQueryResult<ProjectPulls, ApiError>, 'data' | 'error' | 'isError'>,
): ProjectLoad => {
  if (query.data === undefined) {
    return query.isError
      ? { kind: 'failed', project, message: query.error?.message ?? 'The request failed.' }
      : { kind: 'loading', project };
  }
  const { data } = query;
  if (data.state === 'failed') {
    return { kind: 'failed', project, message: data.error ?? 'GitHub could not be read.' };
  }
  if (data.state === 'noGithub') {
    return { kind: 'noGithub', project };
  }
  return {
    kind: 'ok',
    project,
    closedTruncated: data.closedTruncated,
    syncedAt: data.syncedAt,
    syncFailing: data.syncFailing,
    listed: data.pulls.map((pull) => ({
      projectId: project.id,
      projectName: project.name,
      projectSlug: data.slug,
      pull,
    })),
  };
};

export const listedOf = (loads: ReadonlyArray<ProjectLoad>): Array<ListedPull> =>
  loads.flatMap((load) => (load.kind === 'ok' ? load.listed : []));

export const cutProjectNamesOf = (
  loads: ReadonlyArray<ProjectLoad>,
  projectId: number | null,
): Array<string> =>
  loads.flatMap((load) =>
    load.kind === 'ok' &&
    load.closedTruncated &&
    (projectId === null || load.project.id === projectId)
      ? [load.project.name]
      : [],
  );
