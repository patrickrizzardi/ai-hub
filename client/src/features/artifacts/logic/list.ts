import type { SortState } from '@/lib/sort';
import { formatAgo } from '@/lib/duration';
import { compareCells } from '@/lib/sort';

import { matchesSearch } from '../../library/logic/libraryLists';
import type { ArtifactRow } from '../api/types';
import type { NameLookup } from './nameLookup';
import { nameOf } from './nameLookup';

export type SharingValue = ArtifactRow['sharing'];

/** A project filter: every artifact, those with no project, or one project's. */
export type ProjectFilter = 'all' | 'none' | number;

export interface ListRow {
  readonly artifact: ArtifactRow;
  readonly agent: NameLookup;
  readonly project: NameLookup | null;
}

const sharingRank: Record<SharingValue, number> = { public: 2, email: 1, none: 0 };

export const sharingChoices: ReadonlyArray<{ value: SharingValue; label: string }> = [
  { value: 'public', label: 'Public' },
  { value: 'email', label: 'Email' },
  { value: 'none', label: 'Not shared' },
];

export const sharingLabel = (value: SharingValue): string =>
  sharingChoices.find((choice) => choice.value === value)?.label ?? value;

export type SharingFilter = ReadonlySet<SharingValue>;

export const defaultSort: SortState = { key: 'updated', direction: 'desc' };

const cellOf = (row: ListRow, key: string): number | string => {
  switch (key) {
    case 'id':
      return row.artifact.id;
    case 'title':
      return row.artifact.title;
    case 'kind':
      return row.artifact.kinds.join(' ');
    case 'frames':
      return row.artifact.frameCount;
    case 'project':
      return row.project === null ? '' : (nameOf(row.project) ?? '');
    case 'agent':
      return nameOf(row.agent) ?? '';
    case 'sharing':
      return sharingRank[row.artifact.sharing];
    case 'version':
      return row.artifact.latestVersion;
    default:
      return Date.parse(row.artifact.updatedAt);
  }
};

export const sortKinds: Record<string, 'number' | 'text'> = {
  id: 'text',
  title: 'text',
  kind: 'text',
  sharing: 'number',
  frames: 'number',
  project: 'text',
  agent: 'text',
  version: 'number',
  updated: 'number',
};

const matchesProject = (row: ListRow, filter: ProjectFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  return filter === 'none' ? row.artifact.projectId === null : row.artifact.projectId === filter;
};

const matchesSharing = (row: ListRow, sharing: SharingFilter): boolean =>
  sharing.size === 0 || sharing.has(row.artifact.sharing);

/**
 * The rows a project filter, a Sharing filter and a search (id, title or agent) leave, in `sort`
 * order; rows that tie in it come newest Updated first. O(n log n) time, O(n) memory.
 */
export const visibleRows = (
  rows: ReadonlyArray<ListRow>,
  filters: { project: ProjectFilter; sharing: SharingFilter; query: string },
  sort: SortState,
): Array<ListRow> =>
  rows
    .filter((row) => matchesProject(row, filters.project) && matchesSharing(row, filters.sharing))
    .filter((row) =>
      matchesSearch(
        filters.query,
        { id: row.artifact.id },
        row.artifact.title,
        nameOf(row.agent) ?? '',
      ),
    )
    .sort(
      (a, b) =>
        compareCells(
          cellOf(a, sort.key),
          cellOf(b, sort.key),
          sortKinds[sort.key] ?? 'text',
          sort.direction,
        ) || Date.parse(b.artifact.updatedAt) - Date.parse(a.artifact.updatedAt),
    );

/** How many rows a project filter holds among the picked Sharing values, before the search. */
export const countFor = (
  rows: ReadonlyArray<ListRow>,
  filter: ProjectFilter,
  sharing: SharingFilter,
): number =>
  rows.filter((row) => matchesProject(row, filter) && matchesSharing(row, sharing)).length;

export const sharingCountFor = (
  rows: ReadonlyArray<ListRow>,
  filter: ProjectFilter,
  value: SharingValue,
): number =>
  rows.filter((row) => matchesProject(row, filter) && row.artifact.sharing === value).length;

export const filterNameOf = (
  filter: ProjectFilter,
  projects: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): string => {
  if (filter === 'all') {
    return '';
  }
  if (filter === 'none') {
    return 'No project';
  }
  return projects.find((project) => project.id === filter)?.name ?? 'this project';
};

/** Under a day it reads as how long ago; after that, as the date. */
export const updatedText = (iso: string, now: number): string => {
  const ago = now - Date.parse(iso);
  return ago < 86_400_000
    ? formatAgo(ago)
    : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
