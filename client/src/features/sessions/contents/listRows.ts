import type { ContentsPoint } from './points';

/** What the Contents menu's chips narrow the list to. */
export type PointFilter = 'all' | 'you' | 'headings';

export interface PointCounts {
  readonly all: number;
  readonly you: number;
  readonly headings: number;
}

export const countPoints = (points: ReadonlyArray<ContentsPoint>): PointCounts => {
  const you = points.filter((point) => point.kind === 'you').length;
  return { all: points.length, you, headings: points.length - you };
};

/** The points a chip and a search narrow the list to; the search ignores letter case. */
export const filterPoints = (
  points: ReadonlyArray<ContentsPoint>,
  filter: PointFilter,
  query: string,
): ReadonlyArray<ContentsPoint> => {
  const needle = query.trim().toLowerCase();
  return points.filter((point) => {
    if (filter === 'you' && point.kind !== 'you') {
      return false;
    }
    if (filter === 'headings' && point.kind === 'you') {
      return false;
    }
    return needle === '' || point.text.toLowerCase().includes(needle);
  });
};

/** One line of the menu: a point, or the line that opens a turn's points. */
export type ListRow =
  | { readonly type: 'group'; readonly key: string; readonly label: string }
  | { readonly type: 'point'; readonly key: string; readonly point: ContentsPoint };

const groupLabel = (turn: number, hereTurn: number | null): string => {
  const name = turn === 0 ? 'Before your first message' : `Turn ${turn}`;
  return turn === hereTurn ? `${name} · you are here` : name;
};

/**
 * The points as the menu lists them: under a line for the turn of yours that asked for them, so a
 * heading sits under the message that led to it. `hereTurn` is the turn the reader is in.
 */
export const listRows = (
  points: ReadonlyArray<ContentsPoint>,
  hereTurn: number | null,
): ReadonlyArray<ListRow> => {
  const rows: Array<ListRow> = [];
  let turn: number | null = null;
  for (const point of points) {
    if (point.turn !== turn) {
      turn = point.turn;
      rows.push({
        type: 'group',
        key: `turn-${turn}`,
        label: groupLabel(turn, hereTurn),
      });
    }
    rows.push({ type: 'point', key: point.key, point });
  }
  return rows;
};
