import { BOARD_FRAME_MAX, BOARD_FRAME_MIN } from '@shared/validation/ArtifactBoard';

import type { Point } from './marks';

/*
 * The board's geometry, all pure. A board point is "world" px (the placements the server stores);
 * the viewport says where the world sits on screen: screen = world * zoom + pan. A mark's page point
 * is in its frame's own page px, so screen = (frame.x + page.x) * zoom + pan.
 */

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 4;
/** Below this zoom the name tags and marks hide: they would overlap the next row of frames. */
export const DETAIL_ZOOM_MIN = 0.15;
/** A name tag with less than this many px on screen hides. */
export const TAG_VISIBLE_MIN = 90;
/** Under this frame width on screen, a name tag keeps only its icon, title and counts. */
export const TAG_NARROW = 220;
const FIT_PADDING = 56;

export interface Viewport {
  /** Where the world's origin sits on screen, in px. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se';

export const clampZoom = (zoom: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));

/** A frame's rectangle on screen. */
export const screenRect = (placement: Placement, view: Viewport): Placement => ({
  x: placement.x * view.zoom + view.x,
  y: placement.y * view.zoom + view.y,
  width: placement.width * view.zoom,
  height: placement.height * view.zoom,
});

/** A point of a frame's page, on screen. O(1). */
export const pageToScreen = (page: Point, placement: Placement, view: Viewport): Point => ({
  x: (placement.x + page.x) * view.zoom + view.x,
  y: (placement.y + page.y) * view.zoom + view.y,
});

/** A screen point, in the page of the frame under it (the inverse of pageToScreen). O(1). */
export const screenToPage = (screen: Point, placement: Placement, view: Viewport): Point => ({
  x: (screen.x - view.x) / view.zoom - placement.x,
  y: (screen.y - view.y) / view.zoom - placement.y,
});

/** The viewport with its zoom changed to `zoom` and the world point under `anchor` kept still. */
export const zoomAround = (view: Viewport, zoom: number, anchor: Point): Viewport => {
  const next = clampZoom(zoom);
  const worldX = (anchor.x - view.x) / view.zoom;
  const worldY = (anchor.y - view.y) / view.zoom;
  return { zoom: next, x: anchor.x - worldX * next, y: anchor.y - worldY * next };
};

/** Whether a frame's screen rectangle meets the canvas. */
export const intersectsCanvas = (rect: Placement, canvas: Size): boolean =>
  rect.x < canvas.width &&
  rect.x + rect.width > 0 &&
  rect.y < canvas.height &&
  rect.y + rect.height > 0;

/** The ids of the frames on screen: only these run live pages. O(n) time, O(n) memory. */
export const visibleFrameIds = (
  frames: ReadonlyArray<Placement & { readonly id: string }>,
  view: Viewport,
  canvas: Size,
): Set<string> =>
  new Set(
    frames.filter((frame) => intersectsCanvas(screenRect(frame, view), canvas)).map((f) => f.id),
  );

/** The viewport that shows `box` whole, centred, never larger than 100%. */
const fitBox = (box: Placement, canvas: Size, maxZoom: number): Viewport => {
  const zoom = clampZoom(
    Math.min(
      maxZoom,
      (canvas.width - FIT_PADDING * 2) / box.width,
      (canvas.height - FIT_PADDING * 2) / box.height,
    ),
  );
  return {
    zoom,
    x: (canvas.width - box.width * zoom) / 2 - box.x * zoom,
    y: (canvas.height - box.height * zoom) / 2 - box.y * zoom,
  };
};

/** The box around the placements; null for none. */
export const boundsOf = (placements: ReadonlyArray<Placement>): Placement | null => {
  const [first] = placements;
  if (first === undefined) {
    return null;
  }
  const left = Math.min(...placements.map((placement) => placement.x));
  const top = Math.min(...placements.map((placement) => placement.y));
  const right = Math.max(...placements.map((placement) => placement.x + placement.width));
  const bottom = Math.max(...placements.map((placement) => placement.y + placement.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/** Fit all: every frame in view. Room for the name tags is the padding. */
export const fitAll = (placements: ReadonlyArray<Placement>, canvas: Size): Viewport => {
  const box = boundsOf(placements);
  return box === null ? { x: 0, y: 0, zoom: 1 } : fitBox(box, canvas, 1);
};

/** Zoom to frame: one frame fills the canvas (it may zoom in past 100%). */
export const fitFrame = (placement: Placement, canvas: Size): Viewport =>
  fitBox(placement, canvas, ZOOM_MAX);

/** The phone's opening view: the first frame at the canvas width, its top-left corner at the top-left. */
export const openAtFrame = (placement: Placement, canvas: Size): Viewport => {
  const zoom = clampZoom((canvas.width - 16) / placement.width);
  return { zoom, x: 8 - placement.x * zoom, y: 32 - placement.y * zoom };
};

export interface TagBox {
  readonly left: number;
  readonly width: number;
  readonly hidden: boolean;
  readonly narrow: boolean;
}

/**
 * Where a frame's name tag sits along the frame's top edge: it starts at the canvas's left edge
 * when the frame runs off it, ends at the frame's right edge or the canvas's, and hides with less
 * than TAG_VISIBLE_MIN px visible or below DETAIL_ZOOM_MIN.
 */
export const tagBox = (rect: Placement, canvasWidth: number, zoom: number): TagBox => {
  const left = Math.max(rect.x, 0);
  const right = Math.min(rect.x + rect.width, canvasWidth);
  const width = right - left;
  return {
    left,
    width,
    hidden: zoom < DETAIL_ZOOM_MIN || width < TAG_VISIBLE_MIN,
    narrow: rect.width < TAG_NARROW,
  };
};

const clampSize = (size: number): number =>
  Math.min(BOARD_FRAME_MAX, Math.max(BOARD_FRAME_MIN, size));

/**
 * A frame resized by dragging a corner by (dx, dy) world px: the opposite corner stays still and
 * width and height stay inside the contract's 200 to 10000.
 */
export const resizeByCorner = (
  start: Placement,
  corner: Corner,
  dx: number,
  dy: number,
): Placement => {
  const west = corner === 'nw' || corner === 'sw';
  const north = corner === 'nw' || corner === 'ne';
  const width = clampSize(start.width + (west ? -dx : dx));
  const height = clampSize(start.height + (north ? -dy : dy));
  return {
    x: west ? start.x + start.width - width : start.x,
    y: north ? start.y + start.height - height : start.y,
    width,
    height,
  };
};
