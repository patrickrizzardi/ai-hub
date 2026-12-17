import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent,
  ReactElement,
  ReactNode,
  Ref,
} from 'react';
import {
  createContext,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import { cx } from '@/lib/cx';

import type { ShortcutGroup } from './CanvasControls';
import { ShortcutsPopover, ZoomControls } from './CanvasControls';
import type { CanvasItem } from './Minimap';
import { Minimap } from './Minimap';
import { useCanvasCamera } from './useCanvasCamera';
import type { BoxSelect, ScreenRect } from './useCanvasInput';
import { BOX_DEADZONE, rectBetween, useCanvasKeys, useCanvasWheel } from './useCanvasInput';
import type { Rect, Size, View } from './view';
import { viewRect } from './view';

export type { CanvasItem } from './Minimap';
export type { ShortcutGroup } from './CanvasControls';
export type { BoxSelect } from './useCanvasInput';
export type { View } from './view';

/** What a view drawn on the canvas needs to turn a pointer into a point in the world. */
export interface CanvasApi {
  readonly view: () => View;
  /** A screen point (clientX, clientY) as a point in the world. */
  readonly toWorld: (clientX: number, clientY: number) => { x: number; y: number };
  /** The world rectangle on screen now. */
  readonly visibleRect: () => { x: number; y: number; w: number; h: number };
  readonly fit: (animate?: boolean) => void;
  /** Moves the camera so a world point is in the middle of the canvas, keeping the zoom. */
  readonly centreOn: (worldX: number, worldY: number) => void;
  /** Moves keyboard focus to the canvas, so its keys work after a press on a node. */
  readonly focus: () => void;
  /** Space is held: a press on a node pans instead of grabbing the node. */
  readonly panHeld: () => boolean;
}

const CanvasContext = createContext<CanvasApi | null>(null);

/** The canvas the calling node is drawn on. */
export const useCanvas = (): CanvasApi => {
  const api = useContext(CanvasContext);
  if (api === null) {
    throw new Error('useCanvas is used inside a Canvas');
  }
  return api;
};

interface CanvasProps {
  /** The canvas's api for a page that draws controls outside it (a header's Add button). */
  readonly ref?: Ref<CanvasApi>;
  /** Names the canvas for screen readers. */
  readonly label: string;
  /** Everything on the canvas, in world units: what Fit frames and the minimap draws. */
  readonly items: ReadonlyArray<CanvasItem>;
  /** Drawn in the world, so it pans and scales with it. */
  readonly children: ReactNode;
  /** Drawn over the canvas at screen size whatever the zoom, given the camera. */
  readonly overlay?: (view: View, size: Size) => ReactNode;
  /** Shortcuts the page adds to the list. */
  readonly shortcuts?: ReadonlyArray<ShortcutGroup>;
  /** A press on empty canvas that never moved. */
  readonly onBackgroundClick?: (event: PointerEvent<HTMLDivElement>) => void;
  /** A key the canvas does not use, while the canvas itself (not a control on it) has focus. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  /** Shows the crosshair: a line is being drawn. */
  readonly linking?: boolean;
  /**
   * Turns a plain drag on empty space into a selection rectangle; Space with a drag, or the middle
   * button, then pans. Without it a plain drag pans.
   */
  readonly boxSelect?: BoxSelect;
  /** Where the camera starts; with none, the first draw fits everything. */
  readonly initialView?: View | null;
  /** The camera, as it moves, so a page can bring it back after leaving. */
  readonly onViewChange?: (view: View) => void;
}

interface Press {
  readonly id: number;
  /** The button that went down: a right press that never moves is not a click on the background. */
  readonly button: number;
  /** A pan moves the camera; a box draws the selection rectangle. */
  readonly mode: 'pan' | 'box';
  /** Shift was held at the press: a rectangle adds to the selection. */
  readonly shift: boolean;
  readonly sx: number;
  readonly sy: number;
  readonly vx: number;
  readonly vy: number;
  moved: boolean;
}

const cursorOf = (state: {
  linking: boolean;
  panning: boolean;
  boxSelect: boolean;
  space: boolean;
}): string => {
  if (state.linking) {
    return 'cursor-crosshair';
  }
  if (state.panning) {
    return 'cursor-grabbing';
  }
  return state.boxSelect && !state.space ? 'cursor-crosshair' : 'cursor-grab';
};

/**
 * An infinite canvas with no scrollbars and no grid, ported from the approved org chart mockup.
 * Drag on empty space (or, on a canvas that selects with a rectangle, only Space and drag or the
 * middle button), Space and drag, the plain wheel and the arrow keys pan; Ctrl or Cmd with the
 * wheel zooms toward the pointer; Ctrl = and Ctrl − zoom, Ctrl 0 resets to 100%, Shift 1 fits
 * everything. Zoom runs from 25% to 200%. Zoom controls, a minimap and a shortcuts popover sit on
 * its edges. A view draws its nodes as children and claims a press on one with stopPropagation, so
 * only a press on empty canvas pans; the org chart's design and running views and the projects page
 * share it.
 */
export const Canvas = ({
  ref,
  label,
  items,
  children,
  overlay,
  shortcuts = [],
  onBackgroundClick,
  onKeyDown,
  linking = false,
  boxSelect,
  initialView = null,
  onViewChange,
}: CanvasProps): ReactElement => {
  const camera = useCanvasCamera({ items, initialView, onViewChange });
  const { host, view, size, viewRef, sizeRef, setView, stopFly, fit, zoomAbout, centreOn } = camera;
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [marquee, setMarquee] = useState<ScreenRect | null>(null);
  const space = useRef(false);
  const hover = useRef(false);
  const pointer = useRef<[number, number] | null>(null);
  const press = useRef<Press | null>(null);
  const boxRef = useRef(boxSelect);
  boxRef.current = boxSelect;
  const stopEscape = useRef<(() => void) | null>(null);
  const input = useMemo(() => ({ space, hover, pointer, onSpace: setSpaceHeld }), []);
  useEffect((): (() => void) => () => stopEscape.current?.(), []);
  useCanvasWheel(camera);
  useCanvasKeys(camera, input, onKeyDown);

  const api = useMemo<CanvasApi>(
    () => ({
      view: (): View => viewRef.current,
      toWorld: (clientX, clientY): { x: number; y: number } => {
        const box = host.current?.getBoundingClientRect();
        const v = viewRef.current;
        return {
          x: (clientX - (box?.left ?? 0) - v.x) / v.k,
          y: (clientY - (box?.top ?? 0) - v.y) / v.k,
        };
      },
      visibleRect: (): Rect => viewRect(viewRef.current, sizeRef.current),
      fit,
      centreOn,
      focus: (): void => host.current?.focus({ preventScroll: true }),
      panHeld: (): boolean => space.current,
    }),
    [fit, centreOn, host, viewRef, sizeRef],
  );
  useImperativeHandle(ref, () => api, [api]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('[data-canvas-control]') !== null) {
      return;
    }
    // a canvas that selects with a rectangle also pans on a right-button drag, the middle button and Space
    const rightPans = boxRef.current !== undefined && event.button === 2;
    if (event.button !== 0 && event.button !== 1 && !rightPans) {
      return;
    }
    event.preventDefault();
    host.current?.focus({ preventScroll: true });
    stopFly();
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const v = viewRef.current;
    const boxing = boxRef.current !== undefined && event.button === 0 && !space.current;
    press.current = {
      id: event.pointerId,
      button: event.button,
      mode: boxing ? 'box' : 'pan',
      shift: event.shiftKey,
      sx: event.clientX,
      sy: event.clientY,
      vx: v.x,
      vy: v.y,
      moved: false,
    };
    if (boxing) {
      // Escape ends the rectangle and undoes it, and goes no further: the page's own Escape would
      // clear the selection the rectangle is putting back
      const onKey = (key: KeyboardEvent): void => {
        if (key.key !== 'Escape') {
          return;
        }
        key.preventDefault();
        key.stopPropagation();
        const held = press.current;
        press.current = null;
        stopEscape.current?.();
        setMarquee(null);
        if (held?.moved === true) {
          boxRef.current?.cancel();
        }
      };
      window.addEventListener('keydown', onKey, true);
      stopEscape.current = (): void => {
        window.removeEventListener('keydown', onKey, true);
        stopEscape.current = null;
      };
    }
  };
  const moveBox = (held: Press, event: PointerEvent<HTMLDivElement>): void => {
    const dx = event.clientX - held.sx;
    const dy = event.clientY - held.sy;
    if (!held.moved && Math.hypot(dx, dy) < BOX_DEADZONE) {
      return;
    }
    if (!held.moved) {
      held.moved = true;
      boxRef.current?.begin(held.shift);
    }
    const origin = host.current?.getBoundingClientRect();
    const left = origin?.left ?? 0;
    const top = origin?.top ?? 0;
    const rect = rectBetween(
      [held.sx - left, held.sy - top],
      [event.clientX - left, event.clientY - top],
    );
    setMarquee(rect);
    const v = viewRef.current;
    boxRef.current?.change({
      x: (rect.x - v.x) / v.k,
      y: (rect.y - v.y) / v.k,
      w: rect.w / v.k,
      h: rect.h / v.k,
    });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    pointer.current = [event.clientX, event.clientY];
    const held = press.current;
    if (held === null || held.id !== event.pointerId) {
      return;
    }
    if (held.mode === 'box') {
      moveBox(held, event);
      return;
    }
    const dx = event.clientX - held.sx;
    const dy = event.clientY - held.sy;
    if (!held.moved && Math.hypot(dx, dy) < 3) {
      return;
    }
    if (!held.moved) {
      held.moved = true;
      setPanning(true);
    }
    setView({ x: held.vx + dx, y: held.vy + dy, k: viewRef.current.k });
  };
  const endPress = (event: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const held = press.current;
    if (held === null || held.id !== event.pointerId) {
      return;
    }
    press.current = null;
    stopEscape.current?.();
    setPanning(false);
    setMarquee(null);
    if (held.mode === 'box' && held.moved && cancelled) {
      boxRef.current?.cancel();
    }
    if (!held.moved && !cancelled && held.button !== 2) {
      onBackgroundClick?.(event);
    }
  };
  // the keyboard work happens in the document listener; this only keeps Space from scrolling the page
  const onFocusKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.code === 'Space' && event.target === event.currentTarget) {
      event.preventDefault();
    }
  };

  return (
    <CanvasContext.Provider value={api}>
      <div
        ref={host}
        tabIndex={0}
        role="application"
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => endPress(event, false)}
        onPointerCancel={(event) => endPress(event, true)}
        onPointerEnter={() => {
          hover.current = true;
        }}
        onPointerLeave={() => {
          hover.current = false;
        }}
        onKeyDown={onFocusKey}
        onContextMenu={(event) => {
          // the right button pans a rectangle-selecting canvas, so its menu would open at the end of every pan
          if (boxRef.current !== undefined) {
            event.preventDefault();
          }
        }}
        className={cx(
          'absolute inset-0 touch-none overflow-hidden bg-region outline-none select-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-acc)]',
          cursorOf({ linking, panning, boxSelect: boxSelect !== undefined, space: spaceHeld }),
        )}
      >
        <div
          role="group"
          aria-label="Canvas contents"
          className="absolute top-0 left-0 size-0 origin-top-left"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
            // lines and handles keep their on-screen weight when zoomed out
            ['--ls' as string]: String(Math.max(1, 1 / view.k)),
          }}
        >
          {children}
        </div>
        <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden [&>*]:pointer-events-auto">
          {overlay?.(view, size)}
        </div>
        {marquee === null ? null : (
          <div
            aria-hidden
            className="pointer-events-none absolute z-[16] border border-acc bg-acc-soft"
            style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
          />
        )}
        <ZoomControls
          k={view.k}
          onZoomOut={() => zoomAbout(size.w / 2, size.h / 2, 1 / 1.25)}
          onZoomIn={() => zoomAbout(size.w / 2, size.h / 2, 1.25)}
          onReset={() => zoomAbout(size.w / 2, size.h / 2, 'reset')}
          onFit={() => fit()}
        />
        <Minimap items={items} view={view} size={size} onCenter={centreOn} />
        <ShortcutsPopover extra={shortcuts} dragPans={boxSelect === undefined} />
      </div>
    </CanvasContext.Provider>
  );
};
