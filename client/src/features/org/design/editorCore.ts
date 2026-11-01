import type { RefObject } from 'react';

import type { CanvasApi } from '@/components/canvas/Canvas';
import type { ApiError } from '@/features/library/api/http';

import type { OrgChart } from '../api/types';
import type { Drawing, DrawingScene, LineEnd } from '../logic/chart';
import type { SeatInfo, Selection } from './Inspector';
import type { HandleSide } from './SeatNode';

export type Kind = 'delegate' | 'consult';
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
  readonly select: (selection: Selection) => void;
  readonly notify: (message: string, bad?: boolean) => void;
  /** A press elsewhere ends a refused drop's bubble and any error toast. */
  readonly clearTransient: () => void;
  readonly setRefusal: (refusal: Refusal | null) => void;
  /** Shows a seat at `at` until it is released: while it is dragged, and while its save is out. */
  readonly holdSeat: (id: number, at: Spot) => void;
  readonly releaseSeat: (id: number) => void;
  /** Hands over the cleanup of the pointer tracking a gesture started, run when the page closes. */
  readonly keepTracking: (stop: () => void) => void;
}
