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

export const K_MIN = 0.25;
export const K_MAX = 2;

export const clampZoom = (k: number): number => clamp(k, K_MIN, K_MAX);

/** The world rectangle the screen shows. */
export const viewRect = (view: View, size: Size): Rect => ({
  x: -view.x / view.k,
  y: -view.y / view.k,
  w: size.w / view.k,
  h: size.h / view.k,
});

/** Zoom to `nextK`, keeping the world point under screen point (cx, cy) where it is. */
export const zoomAt = (view: View, cx: number, cy: number, nextK: number): View => {
  const k = clampZoom(nextK);
  const wx = (cx - view.x) / view.k;
  const wy = (cy - view.y) / view.k;
  return { x: cx - wx * k, y: cy - wy * k, k };
};

/** The view that shows all of `bounds` with 64px around it, never zoomed in past 100%. */
export const fitView = (bounds: Rect | null, size: Size): View => {
  if (bounds === null || size.w === 0) {
    return { x: 0, y: 0, k: 1 };
  }
  const pad = 64;
  const bw = Math.max(1, bounds.w);
  const bh = Math.max(1, bounds.h);
  const k = clamp(Math.min((size.w - pad * 2) / bw, (size.h - pad * 2) / bh, 1), K_MIN, K_MAX);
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
