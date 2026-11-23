import type { SortState } from '@/lib/sort';
import { compareCells } from '@/lib/sort';

import type { BoardRow } from '../api/boardTypes';
import type { ProjectFilter } from './list';

export interface BoardListRow {
  readonly board: BoardRow;
  readonly agent: string;
  readonly project: string | null;
}

export const boardDefaultSort: SortState = { key: 'updated', direction: 'desc' };

export const boardSortKinds: Record<string, 'number' | 'text'> = {
  title: 'text',
  project: 'text',
  frames: 'number',
  agent: 'text',
  updated: 'number',
};

const cellOf = (row: BoardListRow, key: string): number | string => {
  switch (key) {
    case 'title':
      return row.board.title;
    case 'project':
      return row.project ?? '';
    case 'frames':
      return row.board.frameCount;
    case 'agent':
      return row.agent;
    default:
      return Date.parse(row.board.updatedAt);
  }
};

const matchesProject = (row: BoardListRow, filter: ProjectFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  return filter === 'none' ? row.board.projectId === null : row.board.projectId === filter;
};

/** The boards a project filter and a search (title or agent) leave, in `sort` order. O(n log n) time, O(n) memory. */
export const visibleBoards = (
  rows: ReadonlyArray<BoardListRow>,
  filter: ProjectFilter,
  query: string,
  sort: SortState,
): Array<BoardListRow> => {
  const needle = query.trim().toLowerCase();
  return rows
    .filter((row) => matchesProject(row, filter))
    .filter(
      (row) =>
        needle === '' ||
        row.board.title.toLowerCase().includes(needle) ||
        row.agent.toLowerCase().includes(needle),
    )
    .sort((a, b) =>
      compareCells(
        cellOf(a, sort.key),
        cellOf(b, sort.key),
        boardSortKinds[sort.key] ?? 'text',
        sort.direction,
      ),
    );
};

/** How many boards each project filter holds, before the search. */
export const boardCountFor = (rows: ReadonlyArray<BoardListRow>, filter: ProjectFilter): number =>
  rows.filter((row) => matchesProject(row, filter)).length;
