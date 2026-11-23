import type { ArtifactFrameLayout } from '@shared/validation/Artifact';
import { FRAME_WIDTH_MAX, FRAME_WIDTH_MIN } from '@shared/validation/Artifact';

import type { Point } from './marks';

/*
 * The canvas's geometry, all pure. A canvas point is "world" px (the layout the server stores, plus
 * each page's measured height); the viewport says where the world sits on screen: screen = world *
 * zoom + pan. Nothing scrolls inside a frame, so a mark's page point is in its frame's own page px
 * and screen = (frame.x + page.x) * zoom + pan.
 */

// tall pages need a long way out: a 10,000 px page fits a 700 px canvas at 5%
export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 4;
/** Below this zoom the marks hide: they are unreadable at that size and would cover the page. */
export const DETAIL_ZOOM_MIN = 0.15;
/** Showing a mark zooms in to at least this, so its page can be read. */
export const REVEAL_ZOOM_MIN = 0.5;
/** One line of a wheel measured in lines, and one page of one measured in pages, in px. */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 400;
/** Ctrl or ⌘ with the wheel (and a trackpad pinch) zooms by this much per delta px. */
const WHEEL_ZOOM_RATE = 0.01;
/** A name tag with less than this many px on screen hides. */
export const TAG_VISIBLE_MIN = 90;
/** Under this frame width on screen, a name tag keeps only its icon, title and counts. */
export const TAG_NARROW = 220;
const FIT_PADDING = 56;
/** The margin left and right of the row when Fit all fits its width. */
const FIT_SIDE_MARGIN = 24;

export interface Viewport {
  /** Where the world's origin sits on screen, in px. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** A frame's box in the world: its stored layout and the height its page measured. */
export interface Placement extends ArtifactFrameLayout {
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

/** The viewport with its zoom changed to `zoom` and the world point under `anchor` kept still. */
export const zoomAround = (view: Viewport, zoom: number, anchor: Point): Viewport => {
  const next = clampZoom(zoom);
  const worldX = (anchor.x - view.x) / view.zoom;
  const worldY = (anchor.y - view.y) / view.zoom;
  return { zoom: next, x: anchor.x - worldX * next, y: anchor.y - worldY * next };
};

/** The viewport that shows `box` whole, centred, never larger than `maxZoom`. */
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

/**
 * Fit all: the row's whole width across the canvas with a small margin, the top of the frames
 * under the name tags. The frames' heights do not count: a tall page runs off the bottom and the
 * owner pans down to it. Never zooms in past 100%.
 */
export const fitAll = (placements: ReadonlyArray<Placement>, canvas: Size): Viewport => {
  const box = boundsOf(placements);
  if (box === null) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const zoom = clampZoom(Math.min(1, (canvas.width - FIT_SIDE_MARGIN * 2) / box.width));
  return {
    zoom,
    x: (canvas.width - box.width * zoom) / 2 - box.x * zoom,
    y: FIT_PADDING - box.y * zoom,
  };
};

/** Zoom to frame: one frame fills the canvas (it may zoom in past 100%). */
export const fitFrame = (placement: Placement, canvas: Size): Viewport =>
  fitBox(placement, canvas, ZOOM_MAX);

/** The viewport with the world point `point` at the canvas's centre, zoomed in to at least REVEAL_ZOOM_MIN. */
export const revealViewport = (view: Viewport, point: Point, canvas: Size): Viewport => {
  const zoom = clampZoom(Math.max(view.zoom, REVEAL_ZOOM_MIN));
  return { zoom, x: canvas.width / 2 - point.x * zoom, y: canvas.height / 2 - point.y * zoom };
};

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
 * than TAG_VISIBLE_MIN px visible. The tag keeps its size at every zoom, so it names a frame even
 * when the canvas is zoomed out to hold tall pages.
 */
export const tagBox = (rect: Placement, canvasWidth: number): TagBox => {
  const left = Math.max(rect.x, 0);
  const right = Math.min(rect.x + rect.width, canvasWidth);
  const width = right - left;
  return {
    left,
    width,
    hidden: width < TAG_VISIBLE_MIN,
    narrow: rect.width < TAG_NARROW,
  };
};

const clampWidth = (width: number): number =>
  Math.min(FRAME_WIDTH_MAX, Math.max(FRAME_WIDTH_MIN, width));

/**
 * A frame resized by dragging a corner by dx world px. A frame has a width and no height, so only
 * the corner's side counts: the opposite edge stays still and the width stays inside the contract's
 * FRAME_WIDTH_MIN to FRAME_WIDTH_MAX.
 */
export const resizeByCorner = (
  start: ArtifactFrameLayout,
  corner: Corner,
  dx: number,
): ArtifactFrameLayout => {
  const west = corner === 'nw' || corner === 'sw';
  const width = clampWidth(start.width + (west ? -dx : dx));
  return { x: west ? start.x + start.width - width : start.x, y: start.y, width };
};

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 pixels, 1 lines, 2 pages (WheelEvent.deltaMode). */
  readonly deltaMode: number;
  /** Ctrl or ⌘ held, or a trackpad pinch. */
  readonly zoomGesture: boolean;
}

export type WheelEffect =
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number };

const wheelPixels = (delta: number, mode: number): number => {
  if (mode === 1) {
    return delta * WHEEL_LINE_PX;
  }
  return mode === 2 ? delta * WHEEL_PAGE_PX : delta;
};

/** What a wheel turn does to the canvas: a pinch or Ctrl/⌘ zooms, else the canvas pans with it. O(1). */
export const wheelEffect = (input: WheelInput): WheelEffect => {
  const deltaX = wheelPixels(input.deltaX, input.deltaMode);
  const deltaY = wheelPixels(input.deltaY, input.deltaMode);
  return input.zoomGesture
    ? { kind: 'zoom', factor: Math.exp(-deltaY * WHEEL_ZOOM_RATE) }
    : { kind: 'pan', dx: -deltaX, dy: -deltaY };
};
