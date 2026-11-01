import type { PointerEvent } from 'react';
import { useState } from 'react';

import { inBackground } from '@/lib/background';

import { usePatchSeat, useReloadOrg } from '../api/queries';
import { dropRefusal, movedGroup } from '../logic/chart';
import type { EditorCore, Spot } from './editorCore';
import { membersOf, messageOf, selectionOf } from './editorCore';
import { trackPointer } from './pointerTrack';

/** A drag has to travel this far (screen px) before it is a drag and not a click. */
export const DEADZONE = 4;

const none: ReadonlySet<number> = new Set();

/**
 * Pressing a seat selects it and dragging it moves it, snapped to 8px. Shift+click adds a seat to
 * the selection or takes it out. Dragging any seat of a group moves the whole group by the same
 * offset; a seat outside the selection selects itself alone and drags alone. The drop is judged as
 * one move: refused, every seat goes back with the reason; accepted, each moved seat is saved (PATCH
 * x and y) at once. The owner can be part of a group, and pressing it drags the group's seats, but
 * it is placed from the seats, so it is never saved.
 */
export const useSeatDrag = (
  core: EditorCore,
): {
  readonly dragging: ReadonlySet<number>;
  readonly pressSeat: (id: number, event: PointerEvent<HTMLElement>) => void;
  readonly pressOwner: (event: PointerEvent<HTMLElement>) => void;
} => {
  const patchSeat = usePatchSeat();
  const reload = useReloadOrg();
  const [dragging, setDragging] = useState<ReadonlySet<number>>(none);
  const { drawing, canvas, selection, select, clearTransient, holdSeats, releaseSeats, notify } =
    core;

  // mutateAsync, not mutate's per-call callbacks: those fire only for the hook's latest call, so a
  // second drop before the first PATCH returned left the first seat held, or not put back on failure.
  // A group that only partly saved is reloaded over GET before its seats are let go, so the chart
  // never shows half a move the server does not have.
  const save = (at: ReadonlyMap<number, Spot>): void => {
    const writes = [...at].map(async ([id, spot]) =>
      patchSeat.mutateAsync({ id, body: { x: spot.x, y: spot.y } }),
    );
    inBackground(
      Promise.allSettled(writes)
        .then(async (results) => {
          const failed = results.find((result) => result.status === 'rejected');
          if (failed === undefined) {
            return;
          }
          notify(`Put back: ${messageOf(failed.reason)}`, true);
          if (at.size > 1) {
            await reload();
          }
        })
        .finally(() => releaseSeats(at.keys())),
    );
  };

  /* Follows a press on a member of the selection: a drag moves `movable`, a click calls `click`. */
  const track = (
    event: PointerEvent<HTMLElement>,
    movable: ReadonlyArray<number>,
    click: () => void,
  ): void => {
    const press = { x: event.clientX, y: event.clientY };
    let at: ReadonlyMap<number, Spot> = new Map();
    let moved = false;
    const unchanged = (): boolean =>
      [...at].every(([id, spot]) => {
        const seat = drawing.seats.find((row) => row.id === id);
        return seat?.x === spot.x && seat.y === spot.y;
      });
    const finish = (): void => {
      setDragging(none);
      if (!moved) {
        click();
        return;
      }
      if (unchanged()) {
        releaseSeats(movable);
        return;
      }
      const refused = dropRefusal(drawing, at);
      if (refused === null) {
        save(at);
        return;
      }
      releaseSeats(movable);
      notify(`Put back: ${refused}`, true);
    };
    core.keepTracking(
      trackPointer({
        move: (move) => {
          if (movable.length === 0) {
            return;
          }
          if (!moved && Math.hypot(move.clientX - press.x, move.clientY - press.y) < DEADZONE) {
            return;
          }
          moved = true;
          const k = canvas.current?.view().k ?? 1;
          at = movedGroup(drawing, movable, {
            dx: move.clientX - press.x,
            dy: move.clientY - press.y,
            k,
          });
          setDragging(new Set(movable));
          holdSeats(at);
        },
        up: finish,
        cancel: () => {
          setDragging(none);
          releaseSeats(movable);
        },
      }),
    );
  };

  const claim = (event: PointerEvent<HTMLElement>): boolean => {
    if (event.button !== 0 || canvas.current?.panHeld() === true) {
      return false;
    }
    event.stopPropagation();
    canvas.current?.focus();
    clearTransient();
    return true;
  };

  const pressSeat = (id: number, event: PointerEvent<HTMLElement>): void => {
    if (!claim(event)) {
      return;
    }
    const members = membersOf(selection);
    const was = members.ids.includes(id);
    if (event.shiftKey) {
      const ids = was ? members.ids.filter((other) => other !== id) : [...members.ids, id];
      select(selectionOf(ids, members.owner));
      track(event, was ? [] : ids, () => undefined);
      return;
    }
    if (!was) {
      select({ kind: 'seat', id });
      track(event, [id], () => undefined);
      return;
    }
    // a click on a seat of a group, with no drag, narrows the selection to that seat
    track(event, members.ids, () => select({ kind: 'seat', id }));
  };

  const pressOwner = (event: PointerEvent<HTMLElement>): void => {
    if (!claim(event)) {
      return;
    }
    const members = membersOf(selection);
    if (event.shiftKey) {
      select(selectionOf(members.ids, !members.owner));
      return;
    }
    if (members.owner && members.ids.length > 0) {
      track(event, members.ids, () => select({ kind: 'owner' }));
      return;
    }
    select({ kind: 'owner' });
  };

  return { dragging, pressSeat, pressOwner };
};
