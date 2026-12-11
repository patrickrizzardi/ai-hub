import type { PointerEvent } from 'react';
import { useEffect, useMemo, useState } from 'react';

import { useCreateLine, useCreateOwnerLine } from '../api/queries';
import type { Candidate, LineVerdict } from '../logic/chart';
import { checkLine, OWNER } from '../logic/chart';
import type { EditorCore, End, Kind, Linking, Refusal } from './editorCore';
import { messageOf } from './editorCore';
import { trackPointer } from './pointerTrack';
import { DEADZONE } from './useSeatDrag';
import type { HandleSide } from './SeatNode';

const kindOf = (side: HandleSide, altHeld: boolean): Kind => {
  if (side === 'bottom') {
    return 'delegate';
  }
  return altHeld ? 'observe' : 'consult';
};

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
 * Drawing a line: a drag from a seat's bottom handle (delegate) or a side handle (consult, or
 * observe while Alt is held, read live and again on drop) onto another seat. While it is dragged every seat shows whether it would take the line and the seat
 * under the pointer says why; on release a line the chart's rules allow is created (POST), and one
 * they refuse leaves its reason on screen. A seat may have several leaders, so a delegate line onto a
 * seat that already has one adds a leader and the toast says "also". The owner has a bottom handle
 * of its own: a drag from it is a delegate-kind drag that draws an owner line
 * (POST /org/owner-lines) and is never a consult.
 */
export const useLineDraw = (core: EditorCore, refusal: Refusal | null): LineDraw => {
  const createLine = useCreateLine();
  const createOwnerLine = useCreateOwnerLine();
  const [linking, setLinking] = useState<Linking | null>(null);
  const { drawing, built, canvas, seats, select, notify, setRefusal, clearTransient } = core;

  const verdictFor = (candidate: Candidate): LineVerdict => checkLine(drawing, candidate);

  const draw = (src: End, target: End, kind: Kind, verdict: LineVerdict): void => {
    if (!verdict.ok) {
      return;
    }
    const refuse = (error: unknown): void =>
      setRefusal({
        src,
        target,
        kind,
        title: 'Refused',
        message: messageOf(error),
        offerConsult: false,
      });
    // checkLine never passes a line that ends on the owner; this narrows the type to match
    if (target === OWNER) {
      return;
    }
    if (src === OWNER) {
      createOwnerLine.mutate(
        { seatId: target },
        {
          onSuccess: (line) => {
            select({ kind: 'ownerLine', id: line.id });
            notify(`${seats.get(target)?.name ?? 'The seat'} now reports to you.`);
          },
          onError: refuse,
        },
      );
      return;
    }
    const hadLeader =
      kind === 'delegate' &&
      drawing.lines.some((row) => row.kind === 'delegate' && row.toSeatId === target);
    const name = (id: number): string => seats.get(id)?.name ?? `seat ${id}`;
    createLine.mutate(
      { fromSeatId: src, toSeatId: target, kind, backBrief: false, closingChecklist: true },
      {
        onSuccess: (line) => {
          select({ kind: 'line', id: line.id });
          if (kind === 'delegate') {
            notify(`${name(target)} now ${hadLeader ? 'also ' : ''}reports to ${name(src)}.`);
          }
          if (kind === 'observe') {
            notify(`${name(src)} now observes ${name(target)}.`);
          }
        },
        onError: refuse,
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
      if (inside && key !== String(except)) {
        return key === OWNER ? OWNER : Number(key);
      }
    }
    return null;
  };

  const release = (src: End, side: HandleSide, altHeld: boolean, target: End | null): void => {
    const kind = kindOf(side, altHeld);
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
    select(src === OWNER ? { kind: 'owner' } : { kind: 'seat', id: src });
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
          setLinking({ src, kind: kindOf(side, move.altKey), side, world, target });
        },
        up: (up) => (live ? release(src, side, up.altKey, target) : setLinking(null)),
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

  const linkSide = linking?.side ?? null;
  useEffect(() => {
    if (linkSide === null) {
      return undefined;
    }
    const follow = (event: KeyboardEvent): void => {
      if (event.key === 'Alt') {
        const kind = kindOf(linkSide, event.type === 'keydown');
        setLinking((held) => (held === null || held.kind === kind ? held : { ...held, kind }));
      }
    };
    window.addEventListener('keydown', follow);
    window.addEventListener('keyup', follow);
    return (): void => {
      window.removeEventListener('keydown', follow);
      window.removeEventListener('keyup', follow);
    };
  }, [linkSide]);

  const linkSrc = linking?.src ?? null;
  const linkKind = linking?.kind ?? null;
  const linkTarget = linking?.target ?? null;
  const quick = useMemo(() => {
    const out = new Map<End, LineVerdict>();
    if (linkSrc === null || linkKind === null) {
      return out;
    }
    const ends: Array<End> = [OWNER, ...drawing.seats.map((seat) => seat.id)];
    for (const key of ends) {
      if (key !== linkSrc) {
        out.set(key, checkLine(drawing, { from: linkSrc, to: key, kind: linkKind }));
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
