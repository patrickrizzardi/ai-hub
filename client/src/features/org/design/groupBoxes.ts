import type { OrgGroup } from '../api/types';
import { SEAT_H, SEAT_W } from '../logic/chart';

/** Air between a group's seats and its box edge, on the left, right and bottom. */
export const GROUP_PAD = 16;
/** The strip along the top of a box that holds the group's name, above the highest seat. */
export const GROUP_LABEL_H = 28;

/** A seat as the box needs it: which group it is in, and where it sits now (while dragged, too). */
export interface PlacedSeat {
  readonly groupId: number | null;
  readonly x: number;
  readonly y: number;
}

/** A group's box in world units. */
export interface GroupBox {
  readonly id: number;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * One box per group that has a seat: the bounding rectangle of its seats, plus GROUP_PAD on every
 * side and GROUP_LABEL_H more on top for the name. A group with no seat has no box. Boxes follow the
 * seats they are given, so passing seats at their dragged spots moves the box live. O(groups + seats)
 * time and O(groups) memory.
 */
export const groupBoxes = (
  groups: ReadonlyArray<OrgGroup>,
  seats: ReadonlyArray<PlacedSeat>,
): ReadonlyArray<GroupBox> => {
  const extents = new Map<number, { left: number; top: number; right: number; bottom: number }>();
  for (const seat of seats) {
    if (seat.groupId === null) {
      continue;
    }
    const held = extents.get(seat.groupId);
    extents.set(seat.groupId, {
      left: Math.min(held?.left ?? seat.x, seat.x),
      top: Math.min(held?.top ?? seat.y, seat.y),
      right: Math.max(held?.right ?? seat.x + SEAT_W, seat.x + SEAT_W),
      bottom: Math.max(held?.bottom ?? seat.y + SEAT_H, seat.y + SEAT_H),
    });
  }
  return groups.flatMap((group) => {
    const extent = extents.get(group.id);
    if (extent === undefined) {
      return [];
    }
    return [
      {
        id: group.id,
        name: group.name,
        x: extent.left - GROUP_PAD,
        y: extent.top - GROUP_PAD - GROUP_LABEL_H,
        w: extent.right - extent.left + 2 * GROUP_PAD,
        h: extent.bottom - extent.top + 2 * GROUP_PAD + GROUP_LABEL_H,
      },
    ];
  });
};
