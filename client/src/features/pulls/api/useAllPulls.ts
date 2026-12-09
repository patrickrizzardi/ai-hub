import { inBackground } from '@/lib/background';

import type { Project } from '../../library/api/types';
import type { ProjectLoad } from '../logic/projectLoad';
import { loadOf } from '../logic/projectLoad';
import { useAllProjectPulls } from './pullListQueries';

export interface AllPulls {
  readonly loads: ReadonlyArray<ProjectLoad>;
  readonly retry: (projectIds: ReadonlyArray<number>) => void;
}

export const useAllPulls = (projects: ReadonlyArray<Project> | undefined): AllPulls => {
  const onGithub = (projects ?? []).filter((project) => project.githubUrl !== null);
  const queries = useAllProjectPulls(onGithub);
  const loads = onGithub.map((project, index) => {
    const query = queries[index];
    return query === undefined ? { kind: 'loading' as const, project } : loadOf(project, query);
  });
  const retry = (projectIds: ReadonlyArray<number>): void => {
    onGithub.forEach((project, index) => {
      if (projectIds.includes(project.id)) {
        const refetching = queries[index]?.refetch();
        if (refetching !== undefined) {
          inBackground(refetching);
        }
      }
    });
  };
  return { loads, retry };
};
