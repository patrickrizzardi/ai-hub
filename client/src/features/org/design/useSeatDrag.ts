import type { PointerEvent } from 'react';
import { useState } from 'react';

import { clamp } from '@/lib/clamp';

import { usePatchSeat } from '../api/queries';
import { dropRefusal, snap8, verticalLimits } from '../logic/chart';
import type { EditorCore, Spot } from './editorCore';
import { messageOf } from './editorCore';
import { trackPointer } from './pointerTrack';

/** A drag has to travel this far (screen px) before it is a drag and not a click. */
export const DEADZONE = 4;

/** The whole-grid bound a seat may move to: a limit rounded inward, an unbounded one left alone. */
const gridBound = (limit: number, round: (n: number) => number): number =>
  Number.isFinite(limit) ? round(limit / 8) * 8 : limit;

/**
 * Pressing a seat selects it, and dragging it moves it: snapped to 8px, held between its delegator
 * and its delegates so it never crosses them, put back with the reason when the drop leaves a line
 * with no path, and saved (PATCH x and y) when it is let go.
 */
export const useSeatDrag = (
  core: EditorCore,
): {
  readonly dragging: number | null;
  readonly pressSeat: (id: number, event: PointerEvent<HTMLElement>) => void;
} => {
  const patchSeat = usePatchSeat();
  const [dragging, setDragging] = useState<number | null>(null);
  const { drawing, canvas, select, clearTransient, holdSeat, releaseSeat, notify } = core;

  // mutateAsync, not mutate's per-call callbacks: those fire only for the hook's latest call, so a
  // second drop before the first PATCH returned left the first seat held, or not put back on failure.
  const save = (id: number, at: Spot): void => {
    void patchSeat
      .mutateAsync({ id, body: { x: at.x, y: at.y } })
      .catch((error: unknown) => {
        notify(`Put back: ${messageOf(error)}`, true);
      })
      .finally(() => releaseSeat(id));
  };

  const pressSeat = (id: number, event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || canvas.current?.panHeld() === true) {
      return;
    }
    event.stopPropagation();
    canvas.current?.focus();
    clearTransient();
    select({ kind: 'seat', id });
    const start = drawing.seats.find((seat) => seat.id === id);
    if (start === undefined) {
      return;
    }
    const limits = verticalLimits(drawing, id);
    const lo = gridBound(limits.lo, Math.ceil);
    const hi = gridBound(limits.hi, Math.floor);
    const origin = { x: start.x, y: start.y };
    const press = { x: event.clientX, y: event.clientY };
    let at: Spot = origin;
    let moved = false;
    const finish = (): void => {
      setDragging(null);
      if (!moved || (at.x === origin.x && at.y === origin.y)) {
        releaseSeat(id);
        return;
      }
      const refused = dropRefusal(drawing, id, at.x, at.y);
      if (refused === null) {
        save(id, at);
        return;
      }
      releaseSeat(id);
      notify(`Put back: ${refused}`, true);
    };
    core.keepTracking(
      trackPointer({
        move: (move) => {
          if (!moved && Math.hypot(move.clientX - press.x, move.clientY - press.y) < DEADZONE) {
            return;
          }
          moved = true;
          const k = canvas.current?.view().k ?? 1;
          at = {
            x: origin.x + snap8((move.clientX - press.x) / k),
            y: origin.y + clamp(snap8((move.clientY - press.y) / k), lo, hi),
          };
          setDragging(id);
          holdSeat(id, at);
        },
        up: finish,
        cancel: () => {
          setDragging(null);
          releaseSeat(id);
        },
      }),
    );
  };

  return { dragging, pressSeat };
};
