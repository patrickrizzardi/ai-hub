import type { RefObject } from 'react';

import type { CanvasApi } from '@/components/canvas/Canvas';
import type { LineKind } from '@/components/canvas/LineLayer';
import type { ApiError } from '@/features/library/api/http';

import type { OrgChart } from '../api/types';
import type { Drawing, DrawingScene, LineEnd } from '../logic/chart';
import type { SeatInfo, Selection } from './Inspector';
import type { HandleSide } from './SeatNode';

export type Kind = LineKind;
/** One end of a line: a seat's id, or the owner (where an owner line starts). */
export type End = LineEnd;

/** A line being dragged out from a handle. */
export interface Linking {
  readonly src: End;
  readonly kind: Kind;
  readonly side: HandleSide;
  /** The pointer, in the world. */
  readonly world: { x: number; y: number };
  readonly target: End | null;
}

/** A drop the editor refused, kept on screen until it is dismissed. */
export interface Refusal {
  readonly src: End;
  readonly target: End;
  readonly kind: Kind;
  readonly title: string;
  readonly message: string;
  readonly offerConsult: boolean;
}

export interface Toast {
  readonly message: string;
  readonly bad: boolean;
}

export interface Spot {
  readonly x: number;
  readonly y: number;
}

/** Who is in a selection: its seats, and whether the owner is one of them. */
export interface Members {
  readonly ids: ReadonlyArray<number>;
  readonly owner: boolean;
}

export const membersOf = (selection: Selection): Members => {
  if (selection?.kind === 'seat') {
    return { ids: [selection.id], owner: false };
  }
  if (selection?.kind === 'seats') {
    return { ids: selection.ids, owner: selection.owner };
  }
  return { ids: [], owner: selection?.kind === 'owner' };
};

/** The selection holding these seats and maybe the owner: a group from two members, else one or none. */
export const selectionOf = (ids: ReadonlyArray<number>, owner: boolean): Selection => {
  const unique = [...new Set(ids)];
  const [only] = unique;
  if (unique.length + (owner ? 1 : 0) >= 2) {
    return { kind: 'seats', ids: unique, owner };
  }
  if (only !== undefined) {
    return { kind: 'seat', id: only };
  }
  return owner ? { kind: 'owner' } : null;
};

/**
 * The selection as the chart stands: seats the chart no longer has are dropped, a group left with
 * one seat reads as that seat, and one left with none as no selection. The same selection comes
 * back when nothing was dropped. A line selection is kept as it is; the side column already shows
 * the chart panel for a line that is gone.
 */
export const reconcileSelection = (
  selection: Selection,
  seatIds: ReadonlySet<number>,
): Selection => {
  const { ids, owner } = membersOf(selection);
  if (selection === null || ids.every((id) => seatIds.has(id))) {
    return selection;
  }
  return selectionOf(
    ids.filter((id) => seatIds.has(id)),
    owner,
  );
};

/** The server's refusal as it words it, or a plain line when the answer was not one. */
export const messageOf = (error: unknown): string =>
  (error as Partial<ApiError>).message ?? 'The hub could not save that.';

/**
 * What every part of the Design editor shares: the chart as drawn, the canvas, and the few things a
 * gesture needs to do to the editor's state (select, say something, hold a seat where it was
 * dropped until its save comes back). The gestures are hooks of their own, built on this.
 */
export interface EditorCore {
  readonly chart: OrgChart;
  readonly drawing: Drawing;
  readonly built: DrawingScene;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly canvas: RefObject<CanvasApi | null>;
  readonly selection: Selection;
  readonly select: (selection: Selection) => void;
  readonly notify: (message: string, bad?: boolean) => void;
  /** A press elsewhere ends a refused drop's bubble and any error toast. */
  readonly clearTransient: () => void;
  readonly setRefusal: (refusal: Refusal | null) => void;
  /** Shows seats at these spots until they are released: while dragged, and while their save is out. */
  readonly holdSeats: (at: ReadonlyMap<number, Spot>) => void;
  readonly releaseSeats: (ids: Iterable<number>) => void;
  /** Hands over the cleanup of the pointer tracking a gesture started, run when the page closes. */
  readonly keepTracking: (stop: () => void) => void;
}
