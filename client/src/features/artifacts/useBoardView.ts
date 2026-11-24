import type { RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { View } from '@/components/canvas/view';

import type { Placement, Size } from './logic/boardView';
import { fitAll, fitFrame, openAtFrame, revealViewport, zoomAround } from './logic/boardView';
import type { Point } from './logic/marks';

/** One step of the + and − keys and buttons. */
export const ZOOM_STEP = 1.25;

export interface BoardView {
  readonly canvasRef: RefObject<HTMLDivElement | null>;
  readonly view: View;
  readonly canvas: Size;
  readonly panBy: (dx: number, dy: number) => void;
  /** Zooms by a factor around a screen point (the pointer, a pinch's centre); the canvas centre by default. */
  readonly zoomBy: (factor: number, anchor?: { x: number; y: number }) => void;
  readonly zoomTo100: () => void;
  readonly fitAllFrames: () => void;
  readonly zoomToFrame: (id: string) => void;
  /** Brings a world point to the canvas's centre, zoomed in enough to read the page there. */
  readonly revealPoint: (point: Point) => void;
}

/**
 * The canvas's viewport: where the world sits on the canvas and how big the canvas is. It opens on
 * Fit all once the canvas has a size and every frame's page has reported its height, so the fit
 * holds whole pages (a phone opens on the first frame).
 */
export const useBoardView = (
  frames: ReadonlyArray<Placement & { readonly id: string }>,
  measured: boolean,
  narrow: boolean,
): BoardView => {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const opened = useRef(false);
  const latest = useRef({ frames, canvas });
  latest.current = { frames, canvas };

  useEffect(() => {
    const element = canvasRef.current;
    if (element === null) {
      return undefined;
    }
    const measure = (): void =>
      setCanvas({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return (): void => observer.disconnect();
  }, []);

  useEffect(() => {
    const [first] = frames;
    if (opened.current || !measured || canvas.width === 0 || first === undefined) {
      return;
    }
    opened.current = true;
    setView(narrow ? openAtFrame(first, canvas) : fitAll(frames, canvas));
  }, [frames, measured, canvas, narrow]);

  const zoomBy = useCallback((factor: number, anchor?: { x: number; y: number }): void => {
    const { canvas: size } = latest.current;
    setView((held) =>
      zoomAround(held, held.k * factor, anchor ?? { x: size.width / 2, y: size.height / 2 }),
    );
  }, []);

  return {
    canvasRef,
    view,
    canvas,
    panBy: useCallback(
      (dx, dy) => setView((held) => ({ ...held, x: held.x + dx, y: held.y + dy })),
      [],
    ),
    zoomBy,
    zoomTo100: useCallback(() => {
      const { canvas: size } = latest.current;
      setView((held) => zoomAround(held, 1, { x: size.width / 2, y: size.height / 2 }));
    }, []),
    fitAllFrames: useCallback(
      () => setView(fitAll(latest.current.frames, latest.current.canvas)),
      [],
    ),
    revealPoint: useCallback((point: Point) => {
      setView((held) => revealViewport(held, point, latest.current.canvas));
    }, []),
    zoomToFrame: useCallback((id: string) => {
      const frame = latest.current.frames.find((candidate) => candidate.id === id);
      if (frame !== undefined) {
        setView(fitFrame(frame, latest.current.canvas));
      }
    }, []),
  };
};
