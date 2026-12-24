import type { PullTab } from '../logic/pullListModel';
import { pullTabs } from '../logic/pullListModel';

export const gitTabOf = (params: URLSearchParams): PullTab =>
  pullTabs.find((tab) => tab === params.get('prs')) ?? 'open';

export const gitTabParamsOf = (tab: PullTab): URLSearchParams =>
  tab === 'open' ? new URLSearchParams() : new URLSearchParams({ prs: tab });
