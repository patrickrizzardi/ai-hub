import type { RefObject } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { clamp } from '@/lib/clamp';

import type { CanvasItem } from './Minimap';
import type { Size, View } from './view';
import { boundsOf, clampZoom, fitView, zoomAt } from './view';

const reducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whole-number ease-out for the fly-to: fast first, settling at the end. */
const easeOut = (t: number): number => 1 - (1 - t) ** 3;

export interface Camera {
  readonly host: RefObject<HTMLDivElement | null>;
  readonly view: View;
  readonly size: Size;
  /** The camera as of now, for handlers that must not wait for a render. */
  readonly viewRef: RefObject<View>;
  readonly sizeRef: RefObject<Size>;
  readonly setView: (next: View) => void;
  readonly stopFly: () => void;
  readonly fit: (animate?: boolean) => void;
  /** Zoom about a screen point of the canvas by a factor, or back to 100%. */
  readonly zoomAbout: (cx: number, cy: number, factor: number | 'reset') => void;
  /** Move so the world point is in the middle of the canvas, keeping the zoom. */
  readonly centreOn: (worldX: number, worldY: number) => void;
}

interface CameraOptions {
  readonly items: ReadonlyArray<CanvasItem>;
  readonly initialView: View | null;
  readonly onViewChange: ((view: View) => void) | undefined;
}

/**
 * The canvas camera: its view and size, animated fly-to for Fit, and zoom about a point. With no
 * starting view the first time there is something to frame, it frames it. While the camera is the
 * fitted one (framed on first sight, or by Fit since), a change to the canvas's size frames it
 * again; once the user pans, zooms or centres on something, it stays where they put it.
 */
export const useCanvasCamera = ({ items, initialView, onViewChange }: CameraOptions): Camera => {
  const host = useRef<HTMLDivElement>(null);
  const [view, setViewState] = useState<View>(initialView ?? { x: 0, y: 0, k: 1 });
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const viewRef = useRef(view);
  const sizeRef = useRef(size);
  const itemsRef = useRef(items);
  const changed = useRef(onViewChange);
  const fly = useRef(0);
  const fitted = useRef(initialView !== null);
  // the camera is the fitted one, so a resize frames it again; false once the user moves it
  const follows = useRef(initialView === null);
  // the canvas size the camera was last framed for
  const framedAt = useRef<Size | null>(null);
  itemsRef.current = items;
  sizeRef.current = size;
  changed.current = onViewChange;

  const show = useCallback((next: View): void => {
    viewRef.current = next;
    setViewState(next);
    changed.current?.(next);
  }, []);

  // a move the user made: the camera stays where it is put from now on
  const setView = useCallback(
    (next: View): void => {
      follows.current = false;
      show(next);
    },
    [show],
  );

  const stopFly = useCallback((): void => {
    if (fly.current !== 0) {
      cancelAnimationFrame(fly.current);
      fly.current = 0;
    }
  }, []);

  const flyTo = useCallback(
    (target: View, animate: boolean): void => {
      stopFly();
      const to = { ...target, k: clampZoom(target.k) };
      if (!animate || reducedMotion()) {
        show(to);
        return;
      }
      const from = viewRef.current;
      const t0 = performance.now();
      const step = (now: number): void => {
        const t = clamp((now - t0) / 250, 0, 1);
        const e = easeOut(t);
        // zoom in log space so it looks even
        show({
          x: from.x + (to.x - from.x) * e,
          y: from.y + (to.y - from.y) * e,
          k: Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e),
        });
        fly.current = t < 1 ? requestAnimationFrame(step) : 0;
      };
      fly.current = requestAnimationFrame(step);
    },
    [show, stopFly],
  );

  const fit = useCallback(
    (animate = true): void => {
      follows.current = true;
      framedAt.current = sizeRef.current;
      flyTo(fitView(boundsOf(itemsRef.current), sizeRef.current), animate);
    },
    [flyTo],
  );

  const zoomAbout = useCallback(
    (cx: number, cy: number, factor: number | 'reset'): void => {
      const v = viewRef.current;
      stopFly();
      setView(zoomAt(v, { x: cx, y: cy }, factor === 'reset' ? 1 : v.k * factor));
    },
    [setView, stopFly],
  );

  const centreOn = useCallback(
    (worldX: number, worldY: number): void => {
      const v = viewRef.current;
      stopFly();
      setView({
        x: sizeRef.current.w / 2 - worldX * v.k,
        y: sizeRef.current.h / 2 - worldY * v.k,
        k: v.k,
      });
    },
    [setView, stopFly],
  );

  // the canvas's own size, for Fit, the minimap and the overlay
  useLayoutEffect((): (() => void) | undefined => {
    const element = host.current;
    if (element === null) {
      return undefined;
    }
    const measure = (): void => setSize({ w: element.clientWidth, h: element.clientHeight });
    measure();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return (): void => observer.disconnect();
  }, []);

  // with no saved camera, the first time there is something to frame, frame it; while the camera
  // is still the fitted one, frame it again whenever the canvas changes size
  useLayoutEffect((): void => {
    if (size.w === 0 || items.length === 0) {
      return;
    }
    const resized =
      framedAt.current !== null && (framedAt.current.w !== size.w || framedAt.current.h !== size.h);
    if (!fitted.current || (follows.current && resized)) {
      fitted.current = true;
      framedAt.current = size;
      stopFly();
      show(fitView(boundsOf(items), size));
    }
  }, [items, size, show, stopFly]);

  useEffect((): (() => void) => stopFly, [stopFly]);

  return { host, view, size, viewRef, sizeRef, setView, stopFly, fit, zoomAbout, centreOn };
};
