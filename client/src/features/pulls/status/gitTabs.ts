import type { MergeApproval } from '@shared/validation/Project';

import type { ListedPull, PullTab } from '../logic/pullListModel';
import { inTab, tabCounts } from '../logic/pullListModel';
import { isReadyToMerge } from './prStatusModel';

export const gitPullTabs = ['ready', 'open', 'merged', 'closed'] as const;

export type GitPullTab = (typeof gitPullTabs)[number];

export const gitTabOf = (params: URLSearchParams): GitPullTab =>
  gitPullTabs.find((tab) => tab === params.get('prs')) ?? 'open';

export const gitTabParamsOf = (tab: GitPullTab): URLSearchParams =>
  tab === 'open' ? new URLSearchParams() : new URLSearchParams({ prs: tab });

export const gitTabCounts = (
  listed: ReadonlyArray<ListedPull>,
  mergeOf: (projectId: number) => MergeApproval | null,
): Record<GitPullTab, number> => ({
  ...tabCounts(listed),
  ready: listed.filter(({ pull, projectId }) => isReadyToMerge(pull, mergeOf(projectId))).length,
});

export const inGitTab = (
  listed: ReadonlyArray<ListedPull>,
  tab: GitPullTab,
  mergeOf: (projectId: number) => MergeApproval | null,
): Array<ListedPull> => {
  const asTab: PullTab = tab === 'ready' ? 'open' : tab;
  const rows = inTab(listed, asTab);
  return tab === 'ready'
    ? rows.filter(({ pull, projectId }) => isReadyToMerge(pull, mergeOf(projectId)))
    : rows;
};
