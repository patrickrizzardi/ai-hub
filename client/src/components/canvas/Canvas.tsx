import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent,
  ReactElement,
  ReactNode,
  Ref,
} from 'react';
import { createContext, useContext, useImperativeHandle, useMemo, useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import type { ShortcutGroup } from './CanvasControls';
import { ShortcutsPopover, ZoomControls } from './CanvasControls';
import type { CanvasItem } from './Minimap';
import { Minimap } from './Minimap';
import { useCanvasCamera } from './useCanvasCamera';
import { useCanvasKeys, useCanvasWheel } from './useCanvasInput';
import type { Rect, Size, View } from './view';
import { viewRect } from './view';

export type { CanvasItem } from './Minimap';
export type { ShortcutGroup } from './CanvasControls';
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
  /** Where the camera starts; with none, the first draw fits everything. */
  readonly initialView?: View | null;
  /** The camera, as it moves, so a page can bring it back after leaving. */
  readonly onViewChange?: (view: View) => void;
}

interface Press {
  readonly id: number;
  readonly sx: number;
  readonly sy: number;
  readonly vx: number;
  readonly vy: number;
  moved: boolean;
}

const cursorOf = (linking: boolean, panning: boolean): string => {
  if (linking) {
    return 'cursor-crosshair';
  }
  return panning ? 'cursor-grabbing' : 'cursor-grab';
};

/**
 * An infinite canvas with no scrollbars and no grid, ported from the approved org chart mockup.
 * Drag on empty space, Space and drag, the plain wheel and the arrow keys pan; Ctrl or Cmd with the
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
  initialView = null,
  onViewChange,
}: CanvasProps): ReactElement => {
  const camera = useCanvasCamera({ items, initialView, onViewChange });
  const { host, view, size, viewRef, sizeRef, setView, stopFly, fit, zoomAbout, centreOn } = camera;
  const [panning, setPanning] = useState(false);
  const space = useRef(false);
  const hover = useRef(false);
  const pointer = useRef<[number, number] | null>(null);
  const press = useRef<Press | null>(null);
  const input = useMemo(() => ({ space, hover, pointer }), []);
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
    if (event.button !== 0 && event.button !== 1) {
      return;
    }
    event.preventDefault();
    host.current?.focus({ preventScroll: true });
    stopFly();
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const v = viewRef.current;
    press.current = {
      id: event.pointerId,
      sx: event.clientX,
      sy: event.clientY,
      vx: v.x,
      vy: v.y,
      moved: false,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    pointer.current = [event.clientX, event.clientY];
    const held = press.current;
    if (held === null || held.id !== event.pointerId) {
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
    setPanning(false);
    if (!held.moved && !cancelled) {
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
        className={cx(
          'absolute inset-0 touch-none overflow-hidden bg-region outline-none select-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-acc)]',
          cursorOf(linking, panning),
        )}
      >
        <div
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
        <ZoomControls
          k={view.k}
          onZoomOut={() => zoomAbout(size.w / 2, size.h / 2, 1 / 1.25)}
          onZoomIn={() => zoomAbout(size.w / 2, size.h / 2, 1.25)}
          onReset={() => zoomAbout(size.w / 2, size.h / 2, 'reset')}
          onFit={() => fit()}
        />
        <Minimap items={items} view={view} size={size} onCenter={centreOn} />
        <ShortcutsPopover extra={shortcuts} />
      </div>
    </CanvasContext.Provider>
  );
};
