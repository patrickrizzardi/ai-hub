import type { PullTab } from './pullListModel';
import { pullTabs } from './pullListModel';

export interface PullListAddress {
  readonly tab: PullTab;
  readonly projectId: number | null;
  readonly query: string;
}

export const pullListAddressOf = (params: URLSearchParams): PullListAddress => {
  const tabWord = params.get('prs');
  const projectWord = params.get('project');
  const projectId = projectWord === null ? Number.NaN : Number(projectWord);
  return {
    tab: pullTabs.find((tab) => tab === tabWord) ?? 'open',
    projectId: Number.isInteger(projectId) && projectId > 0 ? projectId : null,
    query: params.get('q') ?? '',
  };
};

export const pullListParamsOf = (address: PullListAddress): URLSearchParams => {
  const params = new URLSearchParams();
  if (address.tab !== 'open') {
    params.set('prs', address.tab);
  }
  if (address.projectId !== null) {
    params.set('project', String(address.projectId));
  }
  if (address.query !== '') {
    params.set('q', address.query);
  }
  return params;
};
