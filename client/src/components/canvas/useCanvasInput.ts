import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';

import type { Camera } from './useCanvasCamera';
import { zoomAt } from './view';

/** What the keyboard handler needs to know about the pointer and Space. */
export interface InputState {
  /** Space is held: a press pans even on a node. */
  readonly space: RefObject<boolean>;
  /** Told when Space goes down or up, for the cursor. */
  readonly onSpace: (held: boolean) => void;
  /** The pointer is over the canvas. */
  readonly hover: RefObject<boolean>;
  /** The last pointer position on screen, for zooming toward it. */
  readonly pointer: RefObject<[number, number] | null>;
}

/*
 * The plain wheel pans, Ctrl or Cmd with it zooms toward the pointer, and the page itself never
 * scrolls or zooms. It is a native listener because a wheel listener has to be non-passive to stop
 * the page.
 */
export const useCanvasWheel = (camera: Camera): void => {
  const { host, viewRef, setView, stopFly } = camera;
  useEffect((): (() => void) | undefined => {
    const element = host.current;
    if (element === null) {
      return undefined;
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      stopFly();
      const box = element.getBoundingClientRect();
      const lineHeight = event.deltaMode === 1 ? 32 : 1;
      const unit = event.deltaMode === 2 ? box.height : lineHeight;
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      const v = viewRef.current;
      if (event.ctrlKey || event.metaKey) {
        setView(
          zoomAt(
            v,
            event.clientX - box.left,
            event.clientY - box.top,
            v.k * Math.exp(-dy * 0.0022),
          ),
        );
        return;
      }
      if (event.shiftKey && dx === 0) {
        dx = dy;
        dy = 0;
      }
      setView({ x: v.x - dx, y: v.y - dy, k: v.k });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return (): void => element.removeEventListener('wheel', onWheel);
  }, [host, viewRef, setView, stopFly]);
};

const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/** The zoom a Ctrl or Cmd key asks for, or null when the key is not a zoom key. */
const zoomFactor = (event: KeyboardEvent): number | 'reset' | null => {
  if (!(event.ctrlKey || event.metaKey)) {
    return null;
  }
  if (event.key === '=' || event.key === '+') {
    return 1.2;
  }
  if (event.key === '-' || event.key === '_') {
    return 1 / 1.2;
  }
  return event.key === '0' ? 'reset' : null;
};

const isFitKey = (event: KeyboardEvent): boolean =>
  event.shiftKey &&
  !(event.ctrlKey || event.metaKey) &&
  (event.code === 'Digit1' || event.key === '!');

/** How far an arrow key pans, in screen px; Shift pans four times as far. */
const arrowPan = (event: KeyboardEvent): { dx: number; dy: number } | null => {
  if (event.ctrlKey || event.metaKey || !event.key.startsWith('Arrow')) {
    return null;
  }
  const step = event.shiftKey ? 192 : 48;
  return {
    dx: { ArrowLeft: step, ArrowRight: -step }[event.key] ?? 0,
    dy: { ArrowUp: step, ArrowDown: -step }[event.key] ?? 0,
  };
};

/*
 * Keys act while the pointer is over the canvas or it has focus: Ctrl = and Ctrl − zoom, Ctrl 0
 * resets to 100%, Shift 1 fits everything, the arrow keys pan and Space turns a press into a pan.
 * The arrows, Space and the page's own keys only count while the canvas itself has focus, not a
 * button on it.
 */
export const useCanvasKeys = (
  camera: Camera,
  input: InputState,
  pageKeys: ((event: KeyboardEvent) => void) | undefined,
): void => {
  const { host, viewRef, sizeRef, setView, stopFly, fit, zoomAbout } = camera;
  const page = useRef(pageKeys);
  page.current = pageKeys;
  useEffect((): (() => void) => {
    const aboutPointer = (factor: number | 'reset'): void => {
      const box = host.current?.getBoundingClientRect();
      const at = input.pointer.current;
      const size = sizeRef.current;
      const over = input.hover.current && at !== null && box !== undefined;
      zoomAbout(over ? at[0] - box.left : size.w / 2, over ? at[1] - box.top : size.h / 2, factor);
    };
    const onKey = (event: KeyboardEvent): void => {
      const element = host.current;
      if (element === null || typing(event.target)) {
        return;
      }
      if (!(input.hover.current || document.activeElement === element)) {
        return;
      }
      const factor = zoomFactor(event);
      if (factor !== null) {
        event.preventDefault();
        aboutPointer(factor);
        return;
      }
      if (isFitKey(event)) {
        event.preventDefault();
        fit();
        return;
      }
      if (event.target !== element && event.target !== document.body) {
        return;
      }
      const pan = arrowPan(event);
      if (pan !== null) {
        event.preventDefault();
        stopFly();
        const v = viewRef.current;
        setView({ x: v.x + pan.dx, y: v.y + pan.dy, k: v.k });
      } else if (event.code === 'Space') {
        event.preventDefault();
        if (!input.space.current) {
          input.space.current = true;
          input.onSpace(true);
        }
      } else {
        page.current?.(event);
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space' && input.space.current) {
        input.space.current = false;
        input.onSpace(false);
      }
    };
    // a Space released while the window had no focus never sends keyup
    const onBlur = (): void => {
      if (input.space.current) {
        input.space.current = false;
        input.onSpace(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return (): void => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [host, input, viewRef, sizeRef, setView, stopFly, fit, zoomAbout]);
};

/** A rectangle on screen, relative to the canvas: left, top, width and height. */
export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * A canvas that selects with a rectangle: a plain drag on empty space draws one instead of panning,
 * and Space with a drag, the middle button or a right-button drag pans.
 */
export interface BoxSelect {
  /** The drag has grown past the click distance and a rectangle is drawn; Shift was held at the press. */
  readonly begin: (additive: boolean) => void;
  /** The rectangle as it is now, in world units. */
  readonly change: (rect: { x: number; y: number; w: number; h: number }) => void;
  /** Escape or the browser took the pointer: whatever the rectangle selected is undone. */
  readonly cancel: () => void;
}

/** A drag on empty space has to travel this far (screen px) before it draws a rectangle. */
export const BOX_DEADZONE = 4;

/** The rectangle between the press and the pointer, either way round. */
export const rectBetween = (
  a: readonly [number, number],
  b: readonly [number, number],
): ScreenRect => ({
  x: Math.min(a[0], b[0]),
  y: Math.min(a[1], b[1]),
  w: Math.abs(a[0] - b[0]),
  h: Math.abs(a[1] - b[1]),
});
