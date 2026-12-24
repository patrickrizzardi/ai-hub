import type { MergeApproval } from '@shared/validation/Project';

import { useProjects } from '../../library/api/queries';

export const useMergeSetting = (projectId: number): MergeApproval | null =>
  useProjects().data?.find((project) => project.id === projectId)?.gitApprovals.merge ?? null;

export const useMergeSettings = (): ((projectId: number) => MergeApproval | null) => {
  const projects = useProjects().data;
  return (projectId) =>
    projects?.find((project) => project.id === projectId)?.gitApprovals.merge ?? null;
};
