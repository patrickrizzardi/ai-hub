import type { ArtifactFrameLayout } from '@shared/validation/Artifact';
import type { PointerEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { View } from '@/components/canvas/view';

import type { ArtifactFrame } from './api/types';
import type { Corner, WheelInput } from './logic/boardView';
import { resizeByCorner, wheelEffect } from './logic/boardView';
import type { Point } from './logic/marks';
import type { BoardView } from './useBoardView';
import { ZOOM_STEP } from './useBoardView';

/** A drag shorter than this many screen px is a click on the name tag, not a move. */
const DRAG_START_PX = 3;

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

interface KeyActions {
  readonly view: BoardView;
  readonly selectedFrameId: string | null;
  readonly onEscape: () => void;
}

/**
 * Keys of the canvas: Space and Ctrl/⌘ held hand the pointer to the canvas (so a drag pans and the
 * wheel zooms over a live page); + and − zoom, Shift+1 is Fit all, Shift+2 Zoom to frame, Escape
 * drops the selection. Typing in a box keeps its keys.
 */
export const useCanvasKeys = ({
  view,
  selectedFrameId,
  onEscape,
}: KeyActions): { readonly spaceHeld: boolean; readonly modifierHeld: boolean } => {
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [modifierHeld, setModifierHeld] = useState(false);
  const { zoomBy, fitAllFrames, zoomToFrame } = view;
  useEffect(() => {
    const onKey = (event: KeyboardEvent, down: boolean): void => {
      if (event.key === 'Control' || event.key === 'Meta') {
        setModifierHeld(down);
      }
      if (isTyping(event.target)) {
        return;
      }
      if (event.key === ' ') {
        setSpaceHeld(down);
        if (down) {
          event.preventDefault();
        }
        return;
      }
      if (!down || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.key === '+' || event.key === '=') {
        zoomBy(ZOOM_STEP);
      } else if (event.key === '-' || event.key === '_') {
        zoomBy(1 / ZOOM_STEP);
      } else if (event.shiftKey && event.code === 'Digit1') {
        fitAllFrames();
      } else if (event.shiftKey && event.code === 'Digit2' && selectedFrameId !== null) {
        zoomToFrame(selectedFrameId);
      } else if (event.key === 'Escape') {
        onEscape();
      }
    };
    const onDown = (event: KeyboardEvent): void => onKey(event, true);
    const onUp = (event: KeyboardEvent): void => onKey(event, false);
    const onBlur = (): void => {
      setSpaceHeld(false);
      setModifierHeld(false);
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return (): void => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [zoomBy, fitAllFrames, zoomToFrame, selectedFrameId, onEscape]);
  return { spaceHeld, modifierHeld };
};

/**
 * The wheel over the canvas: Ctrl/⌘ (and a trackpad pinch) zooms around the pointer; otherwise it
 * pans. It never scrolls a frame. A sandboxed page's wheel never reaches this window, so the page's
 * reporter forwards it, and the returned function applies it the same way (`anchor` is a point of
 * the canvas, in its own px).
 */
export const useCanvasWheel = (view: BoardView): ((input: WheelInput, anchor: Point) => void) => {
  const { canvasRef, zoomBy, panBy } = view;
  const applyWheel = useCallback(
    (input: WheelInput, anchor: Point): void => {
      const effect = wheelEffect(input);
      if (effect.kind === 'zoom') {
        zoomBy(effect.factor, anchor);
      } else {
        panBy(effect.dx, effect.dy);
      }
    },
    [zoomBy, panBy],
  );
  useEffect(() => {
    const element = canvasRef.current;
    if (element === null) {
      return undefined;
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      applyWheel(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          zoomGesture: event.ctrlKey || event.metaKey,
        },
        { x: event.clientX - box.left, y: event.clientY - box.top },
      );
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return (): void => element.removeEventListener('wheel', onWheel);
  }, [canvasRef, applyWheel]);
  return applyWheel;
};

export interface CanvasPointer {
  readonly panning: boolean;
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
}

/**
 * Pan with a drag on empty canvas (or on anywhere with Space held), pinch with two pointers.
 * A press on empty canvas also drops the frame selection.
 */
export const useCanvasPointer = (
  view: BoardView,
  spaceHeld: boolean,
  onEmptyPress: () => void,
): CanvasPointer => {
  const { panBy, zoomBy } = view;
  const [panning, setPanning] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  return {
    panning,
    onPointerDown: (event) => {
      const onEmpty = event.target === event.currentTarget || spaceHeld;
      if (!onEmpty || (event.button !== 0 && event.button !== 1)) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.current.size === 1) {
        onEmptyPress();
        setPanning(true);
      }
    },
    onPointerMove: (event) => {
      const before = pointers.current.get(event.pointerId);
      if (before === undefined) {
        return;
      }
      const now = { x: event.clientX, y: event.clientY };
      const partner = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
      pointers.current.set(event.pointerId, now);
      if (partner === undefined) {
        panBy(now.x - before.x, now.y - before.y);
        return;
      }
      const box = event.currentTarget.getBoundingClientRect();
      const spanBefore = Math.hypot(before.x - partner.x, before.y - partner.y);
      const spanNow = Math.hypot(now.x - partner.x, now.y - partner.y);
      if (spanBefore > 0) {
        zoomBy(spanNow / spanBefore, {
          x: (now.x + partner.x) / 2 - box.left,
          y: (now.y + partner.y) / 2 - box.top,
        });
      }
      panBy((now.x - before.x) / 2, (now.y - before.y) / 2);
    },
    onPointerUp: (event) => {
      pointers.current.delete(event.pointerId);
      if (pointers.current.size === 0) {
        setPanning(false);
      }
    },
  };
};

type Gesture =
  | { readonly kind: 'move'; readonly start: ArtifactFrameLayout; moved: boolean }
  | { readonly kind: 'resize'; readonly corner: Corner; readonly start: ArtifactFrameLayout };

interface ActiveGesture {
  readonly id: string;
  readonly startX: number;
  readonly startY: number;
  readonly how: Gesture;
}

export interface FrameGestures {
  /** Frames being dragged or held at their dropped layout until the hub answers. */
  readonly dragged: Readonly<Record<string, ArtifactFrameLayout>>;
  readonly active: boolean;
  readonly startMove: (frame: ArtifactFrame, event: PointerEvent) => void;
  readonly startResize: (frame: ArtifactFrame, corner: Corner, event: PointerEvent) => void;
}

/**
 * The owner's move (drag the name tag) and resize (drag a corner, which changes the width only: a
 * frame has no height) of a frame. The frame follows the pointer; the drop sends one layout through
 * `onPlace`, and the dropped layout holds until `settled` says the hub answered, so an agent's
 * update arriving meanwhile cannot snap it back.
 */
export const useFrameGestures = (
  frames: ReadonlyArray<ArtifactFrame>,
  viewport: View,
  onPlace: (frame: ArtifactFrame, layout: ArtifactFrameLayout, settled: () => void) => void,
): FrameGestures => {
  const [gesture, setGesture] = useState<ActiveGesture | null>(null);
  const [dragged, setDragged] = useState<Record<string, ArtifactFrameLayout>>({});
  const latest = useRef({ dragged, zoom: viewport.k });
  latest.current = { dragged, zoom: viewport.k };

  useEffect(() => {
    if (gesture === null) {
      return undefined;
    }
    const { id, how } = gesture;
    const forget = (): void => setDragged(({ [id]: _gone, ...rest }) => rest);
    const onMove = (event: globalThis.PointerEvent): void => {
      const { zoom } = latest.current;
      const dx = (event.clientX - gesture.startX) / zoom;
      const dy = (event.clientY - gesture.startY) / zoom;
      if (how.kind === 'resize') {
        setDragged((held) => ({ ...held, [id]: resizeByCorner(how.start, how.corner, dx) }));
        return;
      }
      if (!how.moved && Math.hypot(dx, dy) * zoom < DRAG_START_PX) {
        return;
      }
      how.moved = true;
      setDragged((held) => ({
        ...held,
        [id]: { ...how.start, x: how.start.x + dx, y: how.start.y + dy },
      }));
    };
    const onUp = (): void => {
      setGesture(null);
      const target = frames.find((frame) => frame.id === id);
      const dropped = latest.current.dragged[id];
      if (target === undefined || dropped === undefined || (how.kind === 'move' && !how.moved)) {
        forget();
        return;
      }
      const rounded: ArtifactFrameLayout = {
        x: Math.round(dropped.x),
        y: Math.round(dropped.y),
        width: Math.round(dropped.width),
      };
      setDragged((held) => ({ ...held, [id]: rounded }));
      onPlace(target, rounded, forget);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [gesture, frames, onPlace]);

  const startOf = (frame: ArtifactFrame): ArtifactFrameLayout =>
    dragged[frame.id] ?? { x: frame.x, y: frame.y, width: frame.width };
  return {
    dragged,
    active: gesture !== null,
    startMove: (frame, event) =>
      setGesture({
        id: frame.id,
        startX: event.clientX,
        startY: event.clientY,
        how: { kind: 'move', start: startOf(frame), moved: false },
      }),
    startResize: (frame, corner, event) =>
      setGesture({
        id: frame.id,
        startX: event.clientX,
        startY: event.clientY,
        how: { kind: 'resize', corner, start: startOf(frame) },
      }),
  };
};
