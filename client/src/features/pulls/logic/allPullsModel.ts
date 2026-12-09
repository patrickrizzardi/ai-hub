import type { ProjectLoad } from './projectLoad';
import type { ListedPull, PullTab } from './pullListModel';
import { matchesPullSearch, tabNouns } from './pullListModel';

export type ShownLoad = Exclude<ProjectLoad, { readonly kind: 'noGithub' }>;

export const openCountOf = (load: ProjectLoad): number =>
  load.kind === 'ok' ? load.listed.filter(({ pull }) => pull.state === 'open').length : 0;

const byName = (left: ShownLoad, right: ShownLoad): number =>
  left.project.name.localeCompare(right.project.name, undefined, { sensitivity: 'base' });

const chipRank = (load: ShownLoad): number => {
  if (load.kind === 'ok') {
    return 0;
  }
  return load.kind === 'loading' ? 1 : 2;
};

export const chipLoadsOf = (loads: ReadonlyArray<ProjectLoad>): Array<ShownLoad> =>
  loads
    .filter((load): load is ShownLoad => load.kind !== 'noGithub')
    .sort(
      (left, right) =>
        chipRank(left) - chipRank(right) ||
        openCountOf(right) - openCountOf(left) ||
        byName(left, right),
    );

export const failedLoadsOf = (
  loads: ReadonlyArray<ProjectLoad>,
): Array<Extract<ProjectLoad, { readonly kind: 'failed' }>> =>
  loads.filter(
    (load): load is Extract<ProjectLoad, { readonly kind: 'failed' }> => load.kind === 'failed',
  );

export const loadingNamesOf = (loads: ReadonlyArray<ProjectLoad>): Array<string> =>
  loads.filter((load) => load.kind === 'loading').map((load) => load.project.name);

export const filterListed = (
  listed: ReadonlyArray<ListedPull>,
  projectId: number | null,
  query: string,
): Array<ListedPull> =>
  listed.filter(
    (entry) =>
      (projectId === null || entry.projectId === projectId) && matchesPullSearch(entry, query),
  );

export const joinNames = (names: ReadonlyArray<string>): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const orderWords: Record<PullTab, string> = {
  open: 'newest update first',
  merged: 'newest merge first',
  closed: 'newest first',
};

export const scopeLineOf = (
  tab: PullTab,
  projectName: string | null,
  query: string,
  loadingNames: ReadonlyArray<string>,
): string => {
  const base =
    projectName === null && query === ''
      ? `${tabNouns[tab]} across your projects, ${orderWords[tab]}.`
      : `${tabNouns[tab]}${projectName === null ? '' : ` in ${projectName}`}${
          query === '' ? '' : ` matching “${query}”`
        }, ${orderWords[tab]}.`;
  return loadingNames.length === 0
    ? base
    : `${base} Still reading ${joinNames(loadingNames)} from GitHub; their rows join the list in order as they arrive.`;
};

export const railPullsOf = (
  loads: ReadonlyArray<ProjectLoad>,
  selected: boolean,
): {
  readonly selected: boolean;
  readonly openCount: number | null;
  readonly loading: boolean;
} => ({
  selected,
  openCount: loads.some((load) => load.kind === 'ok')
    ? loads.reduce((sum, load) => sum + openCountOf(load), 0)
    : null,
  loading: loads.some((load) => load.kind === 'loading'),
});
