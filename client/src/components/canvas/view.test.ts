import { describe, expect, it } from 'bun:test';

import type { View, ZoomLimits } from './view';
import { CHART_ZOOM, clampZoom, fitView, zoomAt } from './view';

const view: View = { x: 120, y: 60, k: 0.5 };
const wideLimits: ZoomLimits = { min: 0.02, max: 4 };

// Bug: zooming drifts the content under the pointer instead of keeping it still. Tier: Medium
// (the camera both canvases stand on).
describe('zoomAt', () => {
  it('keeps the world point under the pointer still', () => {
    const next = zoomAt(view, { x: 300, y: 200 }, 2);
    expect((300 - view.x) / view.k).toBeCloseTo((300 - next.x) / next.k, 6);
    expect((200 - view.y) / view.k).toBeCloseTo((200 - next.y) / next.k, 6);
  });

  it('stops at the limits it is given, the chart canvases by default', () => {
    expect(zoomAt(view, { x: 0, y: 0 }, 0.0001).k).toBe(CHART_ZOOM.min);
    expect(zoomAt(view, { x: 0, y: 0 }, 99).k).toBe(CHART_ZOOM.max);
    expect(zoomAt(view, { x: 0, y: 0 }, 0.0001, wideLimits).k).toBe(0.02);
    expect(zoomAt(view, { x: 0, y: 0 }, 99, wideLimits).k).toBe(4);
  });
});

describe('clampZoom', () => {
  it('keeps a zoom between the limits', () => {
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(0)).toBe(CHART_ZOOM.min);
    expect(clampZoom(0, wideLimits)).toBe(0.02);
  });
});

describe('fitView', () => {
  const size = { w: 1000, h: 800 };

  it('centres the bounds and never zooms in past the maxK it is given', () => {
    const fit = fitView({ x: 0, y: 0, w: 200, h: 200 }, size);
    expect(fit).toEqual({ k: 1, x: 400, y: 300 });
    const zoomedIn = fitView({ x: 0, y: 0, w: 100, h: 100 }, size, {
      pad: 56,
      maxK: 4,
      limits: wideLimits,
    });
    expect(zoomedIn.k).toBe(4);
  });

  it('frames nothing at 100%', () => {
    expect(fitView(null, size)).toEqual({ x: 0, y: 0, k: 1 });
  });
});
