import { assignLevels, spreadClear } from '@/components/canvas/bandLanes';
import type { Point } from '@/components/canvas/routing';

import { LEVEL_PITCH, NODE_H, NODE_W } from './geometry';

/*
 * A session's delegates in rows, drawn with gutter routing: the cards stand in aligned columns,
 * each with a gutter to its left that holds one lane per row of the column, and every line has its
 * own way down. A line leaves the parent from its own port, drops to its own lane in the band
 * between the parent and the first row, runs across to the gutter beside its card's column, drops
 * straight down that lane, turns in just above its card and enters the card's top. Nothing runs
 * round the outside of the block, and no two lines share a segment, so each can be followed from the
 * parent to its card.
 *
 * Lane order in a gutter: the first row takes the lane nearest the column, so a line turning in at
 * an upper row never crosses one going on down. Ports: the parent's ports are handed out in the order
 * of the lanes' x, so the lines to the left never cross those to the right, and lines that lean the
 * same way are staggered so none crosses another. Band lanes go to the first y where the line's run
 * clears every run already there and sits below every line it would otherwise cross, so runs that
 * do not overlap in x share a y and the band is only as tall as the overlap needs.
 *
 * Pure geometry, in the block's own frame: x 0 is the block's left edge (the first gutter's), y 0 is
 * the parent's top.
 */

const LANE_STEP = 8;
/** Clearance between a gutter's outer lane and the card beside it. */
const GUTTER_EDGE = 12;
/** The first band lane sits this far under the parent. */
const BAND_TOP = 12;
/** A line turns in this far above its card, and the band ends this far above the first turn. */
const TURN_RISE = 20;
/** Ports keep this far in from the parent's corners. */
const PORT_MARGIN = 8;

/** One delegate to place: its subtree's width, where the card's centre is in it, and how tall it is. */
export interface BlockChild {
  readonly id: string;
  readonly slotWidth: number;
  /** The card's centre, from the subtree's left edge. */
  readonly centre: number;
  /** Everything the subtree takes below its card's top, the gap to the next row included. */
  readonly slotHeight: number;
}

export interface BlockLine {
  readonly id: string;
  readonly pts: ReadonlyArray<Point>;
}

export interface Block {
  /** Where each child's subtree starts, from the block's left edge and the parent's top. */
  readonly slots: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number }>;
  /** The parent's centre: over the first row's cards. */
  readonly parentCentre: number;
  readonly width: number;
  readonly lines: ReadonlyArray<BlockLine>;
}

/** A child once placed in its column and row, and the lane of its gutter it drops down. */
interface Entry {
  readonly child: BlockChild;
  readonly row: number;
  readonly cardX: number;
  readonly laneX: number;
  portX: number;
  /** Where its run across the band sits, as a count of lanes below the first. */
  level: number;
}

/**
 * The block for `rows` of delegates (the first row full, each later one no longer): where every
 * subtree starts, and the gutter-routed line to each card. O(n^2) time in the delegates (the band
 * lanes), O(n) memory.
 */
export const blockOf = (rows: ReadonlyArray<ReadonlyArray<BlockChild>>): Block => {
  const columns = rows[0]?.length ?? 0;
  const column = (index: number): ReadonlyArray<BlockChild> =>
    rows.flatMap((row) => row[index] ?? []);
  const columnWidths = Array.from({ length: columns }, (_, c) =>
    Math.max(...column(c).map((child) => child.slotWidth)),
  );
  const gutterWidths = Array.from(
    { length: columns },
    (_, c) => (column(c).length - 1) * LANE_STEP + 2 * GUTTER_EDGE,
  );
  const columnLefts: Array<number> = [];
  let cursor = 0;
  for (let c = 0; c < columns; c += 1) {
    columnLefts.push(cursor + (gutterWidths[c] ?? 0));
    cursor = (columnLefts[c] ?? 0) + (columnWidths[c] ?? 0);
  }
  const entries: Array<Entry> = rows.flatMap((row, r) =>
    row.map((child, c) => ({
      child,
      row: r,
      cardX: (columnLefts[c] ?? 0) + child.centre,
      // the first row takes the lane nearest the column
      laneX: (columnLefts[c] ?? 0) - GUTTER_EDGE - r * LANE_STEP,
      portX: 0,
      level: 0,
    })),
  );
  const firstRow = entries.filter((entry) => entry.row === 0);
  const parentCentre =
    ((firstRow[0]?.cardX ?? NODE_W / 2) + (firstRow.at(-1)?.cardX ?? NODE_W / 2)) / 2;
  // ports go out in the order of the lanes, so lines to the left never cross lines to the right
  const byLane = [...entries].sort((a, b) => a.laneX - b.laneX);
  const parentLeft = parentCentre - NODE_W / 2;
  const portXs = spreadClear(
    parentLeft + PORT_MARGIN,
    parentLeft + NODE_W - PORT_MARGIN,
    entries.map((entry) => entry.laneX),
    byLane.length,
  );
  byLane.forEach((entry, i) => {
    entry.portX = portXs[i] ?? parentCentre;
  });
  const deepest = assignLevels(byLane);
  const laneY = (level: number): number => NODE_H + BAND_TOP + level * LANE_STEP;
  const rowTops: Array<number> = [Math.max(LEVEL_PITCH, laneY(deepest) + BAND_TOP + TURN_RISE)];
  rows.forEach((row, r) => {
    rowTops.push((rowTops[r] ?? 0) + Math.max(...row.map((child) => child.slotHeight)));
  });
  const lines = entries.map(({ child, row, cardX, laneX, portX, level }) => {
    const top = rowTops[row] ?? 0;
    return {
      id: child.id,
      pts: [
        [portX, NODE_H],
        [portX, laneY(level)],
        [laneX, laneY(level)],
        [laneX, top - TURN_RISE],
        [cardX, top - TURN_RISE],
        [cardX, top],
      ] as const satisfies ReadonlyArray<Point>,
    };
  });
  return {
    slots: rows.flatMap((row, r) =>
      row.map((child, c) => ({ id: child.id, x: columnLefts[c] ?? 0, y: rowTops[r] ?? 0 })),
    ),
    parentCentre,
    width: cursor,
    lines,
  };
};
