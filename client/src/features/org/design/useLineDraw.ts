import type { PointerEvent } from 'react';
import { useMemo, useState } from 'react';

import { useCreateLine } from '../api/queries';
import type { Candidate, LineVerdict } from '../logic/chart';
import { checkLine, OWNER } from '../logic/chart';
import type { EditorCore, End, Kind, Linking, Refusal } from './editorCore';
import { messageOf } from './editorCore';
import { trackPointer } from './pointerTrack';
import { DEADZONE } from './useSeatDrag';
import type { HandleSide } from './SeatNode';

export interface LineDraw {
  readonly linking: Linking | null;
  /** Every other seat's verdict for the line being drawn, without routing (the cheap pass). */
  readonly quick: ReadonlyMap<End, LineVerdict>;
  /** The full verdict (routing included) for the seat the pointer is over. */
  readonly liveVerdict: LineVerdict | null;
  readonly pressHandle: (src: End, side: HandleSide, event: PointerEvent<HTMLElement>) => void;
  /** Offers the refused delegate drop as a consult line instead. */
  readonly makeConsult: () => void;
}

/**
 * Drawing a line: a drag from a seat's bottom handle (delegate) or a side handle (consult) onto
 * another seat. While it is dragged every seat shows whether it would take the line and the seat
 * under the pointer says why; on release a line the chart's rules allow is created (POST), and one
 * they refuse leaves its reason on screen. The owner has no handles and is never a line end.
 */
export const useLineDraw = (core: EditorCore, refusal: Refusal | null): LineDraw => {
  const createLine = useCreateLine();
  const [linking, setLinking] = useState<Linking | null>(null);
  const { drawing, built, canvas, select, setRefusal, clearTransient } = core;

  const verdictFor = (candidate: Candidate): LineVerdict => checkLine(drawing, candidate);

  const draw = (src: End, target: End, kind: Kind, verdict: LineVerdict): void => {
    if (!verdict.ok) {
      return;
    }
    createLine.mutate(
      { fromSeatId: src, toSeatId: target, kind, backBrief: false, closingChecklist: true },
      {
        onSuccess: (line) => select({ kind: 'line', id: line.id }),
        onError: (error) =>
          setRefusal({
            src,
            target,
            kind,
            title: 'Refused',
            message: messageOf(error),
            offerConsult: false,
          }),
      },
    );
  };

  const boxAt = (world: { x: number; y: number }, except: End): End | null => {
    for (const [key, box] of Object.entries(built.scene.boxes)) {
      const inside =
        world.x >= box.x &&
        world.x <= box.x + box.w &&
        world.y >= box.y &&
        world.y <= box.y + box.h;
      if (inside && key !== OWNER && Number(key) !== except) {
        return Number(key);
      }
    }
    return null;
  };

  const release = (src: End, kind: Kind, target: End | null): void => {
    setLinking(null);
    if (target === null) {
      return;
    }
    const verdict = verdictFor({ from: src, to: target, kind });
    if (verdict.ok) {
      draw(src, target, kind, verdict);
    } else {
      setRefusal({ src, target, kind, ...verdict });
    }
  };

  const pressHandle = (src: End, side: HandleSide, event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || canvas.current?.panHeld() === true) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    canvas.current?.focus();
    clearTransient();
    select({ kind: 'seat', id: src });
    const kind: Kind = side === 'bottom' ? 'delegate' : 'consult';
    const press = { x: event.clientX, y: event.clientY };
    let live = false;
    let target: End | null = null;
    core.keepTracking(
      trackPointer({
        move: (move) => {
          if (!live && Math.hypot(move.clientX - press.x, move.clientY - press.y) < DEADZONE) {
            return;
          }
          live = true;
          const world = canvas.current?.toWorld(move.clientX, move.clientY) ?? { x: 0, y: 0 };
          target = boxAt(world, src);
          setLinking({ src, kind, side, world, target });
        },
        up: () => (live ? release(src, kind, target) : setLinking(null)),
        cancel: () => setLinking(null),
      }),
    );
  };

  const makeConsult = (): void => {
    if (refusal === null) {
      return;
    }
    const verdict = verdictFor({ from: refusal.src, to: refusal.target, kind: 'consult' });
    if (verdict.ok) {
      setRefusal(null);
      draw(refusal.src, refusal.target, 'consult', verdict);
    } else {
      setRefusal({ ...refusal, kind: 'consult', ...verdict });
    }
  };

  const linkSrc = linking?.src ?? null;
  const linkKind = linking?.kind ?? null;
  const linkTarget = linking?.target ?? null;
  const quick = useMemo(() => {
    const out = new Map<End, LineVerdict>();
    if (linkSrc === null || linkKind === null) {
      return out;
    }
    for (const { id: key } of drawing.seats) {
      if (key !== linkSrc) {
        out.set(
          key,
          checkLine(drawing, { from: linkSrc, to: key, kind: linkKind }, { route: false }),
        );
      }
    }
    return out;
  }, [linkSrc, linkKind, drawing]);
  const liveVerdict = useMemo(
    () =>
      linkSrc === null || linkKind === null || linkTarget === null
        ? null
        : checkLine(drawing, { from: linkSrc, to: linkTarget, kind: linkKind }),
    [linkSrc, linkKind, linkTarget, drawing],
  );

  return { linking, quick, liveVerdict, pressHandle, makeConsult };
};
