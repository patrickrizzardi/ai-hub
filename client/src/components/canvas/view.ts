import { clamp } from '@/lib/clamp';

/** The canvas camera: where the world's origin sits on screen, and the zoom (1 is 100%). */
export interface View {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Size {
  readonly w: number;
  readonly h: number;
}

/** How far a canvas may zoom out and in (1 is 100%). Each canvas passes its own. */
export interface ZoomLimits {
  readonly min: number;
  readonly max: number;
}

/** The org chart canvases' limits; the artifact canvas passes wider ones for tall pages. */
export const CHART_ZOOM: ZoomLimits = { min: 0.25, max: 2 };

export const clampZoom = (k: number, limits: ZoomLimits = CHART_ZOOM): number =>
  clamp(k, limits.min, limits.max);

/** The world rectangle the screen shows. */
export const viewRect = (view: View, size: Size): Rect => ({
  x: -view.x / view.k,
  y: -view.y / view.k,
  w: size.w / view.k,
  h: size.h / view.k,
});

/** Zoom to `nextK`, keeping the world point under the screen point `at` where it is. */
export const zoomAt = (
  view: View,
  at: { readonly x: number; readonly y: number },
  nextK: number,
  limits: ZoomLimits = CHART_ZOOM,
): View => {
  const k = clampZoom(nextK, limits);
  const wx = (at.x - view.x) / view.k;
  const wy = (at.y - view.y) / view.k;
  return { x: at.x - wx * k, y: at.y - wy * k, k };
};

/** How `fitView` frames: the space kept around the bounds, the zoom it never exceeds, the limits. */
export interface FitOptions {
  readonly pad: number;
  readonly maxK: number;
  readonly limits: ZoomLimits;
}

export const CHART_FIT: FitOptions = { pad: 64, maxK: 1, limits: CHART_ZOOM };

/** The view that shows all of `bounds`, centred, with `pad` px around it and never zoomed in past `maxK`. */
export const fitView = (
  bounds: Rect | null,
  size: Size,
  { pad, maxK, limits }: FitOptions = CHART_FIT,
): View => {
  if (bounds === null || size.w === 0) {
    return { x: 0, y: 0, k: 1 };
  }
  const bw = Math.max(1, bounds.w);
  const bh = Math.max(1, bounds.h);
  const k = clampZoom(Math.min((size.w - pad * 2) / bw, (size.h - pad * 2) / bh, maxK), limits);
  return { x: (size.w - bw * k) / 2 - bounds.x * k, y: (size.h - bh * k) / 2 - bounds.y * k, k };
};

/** The rectangle that holds every rectangle in `items`, or null for none. */
export const boundsOf = (items: ReadonlyArray<Rect>): Rect | null => {
  if (items.length === 0) {
    return null;
  }
  const x1 = Math.min(...items.map((item) => item.x));
  const y1 = Math.min(...items.map((item) => item.y));
  const x2 = Math.max(...items.map((item) => item.x + item.w));
  const y2 = Math.max(...items.map((item) => item.y + item.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
};

/** How the minimap maps the world: its top-left in world units, the scale, and the centring. */
export interface MapFrame {
  readonly bx: number;
  readonly by: number;
  readonly s: number;
  readonly ox: number;
  readonly oy: number;
}

/** A frame holding every item and the visible rectangle, with 20 world units around them. */
export const mapFrame = (items: ReadonlyArray<Rect>, visible: Rect, size: Size): MapFrame => {
  const all = boundsOf([...items, visible]) ?? visible;
  const pad = 20;
  const bw = all.w + pad * 2;
  const bh = all.h + pad * 2;
  const s = Math.min(size.w / bw, size.h / bh);
  return {
    bx: all.x - pad,
    by: all.y - pad,
    s,
    ox: (size.w - bw * s) / 2,
    oy: (size.h - bh * s) / 2,
  };
};
