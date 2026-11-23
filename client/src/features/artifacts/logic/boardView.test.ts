import { describe, expect, it } from 'bun:test';

import type { Placement, Viewport } from './boardView';
import {
  clampZoom,
  fitAll,
  resizeByCorner,
  revealViewport,
  screenRect,
  tagBox,
  wheelEffect,
  zoomAround,
} from './boardView';

const frame: Placement = { x: 400, y: -200, width: 1280, height: 800 };
const view: Viewport = { x: 120, y: 60, zoom: 0.5 };

// Bug: a mark lands off its spot because page px do not map to screen px the way the overlay draws
// them. Tier: Medium (pure geometry the marks stand on).
describe('screenRect', () => {
  it('puts a frame at its world position times the zoom plus the pan', () => {
    expect(screenRect(frame, view)).toEqual({ x: 320, y: -40, width: 640, height: 400 });
  });
});

describe('zoomAround', () => {
  it('keeps the world point under the pointer still', () => {
    const anchor = { x: 300, y: 200 };
    const worldBefore = { x: (anchor.x - view.x) / view.zoom, y: (anchor.y - view.y) / view.zoom };
    const after = zoomAround(view, 2, anchor);
    expect((anchor.x - after.x) / after.zoom).toBeCloseTo(worldBefore.x, 6);
    expect((anchor.y - after.y) / after.zoom).toBeCloseTo(worldBefore.y, 6);
  });

  it('stops at 2% and 400%, so a very tall page can be fitted', () => {
    expect(zoomAround(view, 0.0001, { x: 0, y: 0 }).zoom).toBe(0.02);
    expect(zoomAround(view, 99, { x: 0, y: 0 }).zoom).toBe(4);
  });
});

// Bug: Fit all cuts off a tall page or leaves a frame out because heights are ignored.
// Tier: Medium (what the card's exit test checks).
describe('fitAll', () => {
  it('centres the frames and never zooms in past 100%', () => {
    const fit = fitAll([{ x: 0, y: 0, width: 200, height: 200 }], { width: 1000, height: 800 });
    expect(fit.zoom).toBe(1);
    expect(fit.x).toBe(400);
    expect(fit.y).toBe(300);
  });

  it('holds three side-by-side frames of different measured heights, the tallest whole', () => {
    const canvas = { width: 1000, height: 700 };
    const row: Array<Placement> = [
      { x: 0, y: 0, width: 1280, height: 3000 },
      { x: 1360, y: 0, width: 1280, height: 6200 },
      { x: 2720, y: 0, width: 1280, height: 4100 },
    ];
    const fit = fitAll(row, canvas);
    for (const placement of row) {
      const rect = screenRect(placement, fit);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(canvas.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(canvas.height);
    }
    // the tallest page sets the zoom: (700 - 2 * 56) / 6200
    expect(fit.zoom).toBeCloseTo(588 / 6200, 6);
  });
});

describe('revealViewport', () => {
  const canvas = { width: 1000, height: 700 };

  it('puts the world point at the canvas centre', () => {
    const shown = revealViewport({ x: 0, y: 0, zoom: 1 }, { x: 900, y: 4200 }, canvas);
    expect(900 * shown.zoom + shown.x).toBeCloseTo(500, 6);
    expect(4200 * shown.zoom + shown.y).toBeCloseTo(350, 6);
  });

  it('zooms in to 50% from further out, and keeps a zoom already past it', () => {
    expect(revealViewport({ x: 0, y: 0, zoom: 0.1 }, { x: 0, y: 0 }, canvas).zoom).toBe(0.5);
    expect(revealViewport({ x: 0, y: 0, zoom: 2 }, { x: 0, y: 0 }, canvas).zoom).toBe(2);
  });
});

describe('tagBox', () => {
  it('starts at the canvas edge when the frame runs off it', () => {
    const box = tagBox({ x: -300, y: 0, width: 800, height: 500 }, 1000);
    expect(box.left).toBe(0);
    expect(box.width).toBe(500);
    expect(box.hidden).toBe(false);
  });

  it('hides with under 90px visible, and not at a low zoom', () => {
    expect(tagBox({ x: -750, y: 0, width: 800, height: 500 }, 1000).hidden).toBe(true);
    expect(tagBox({ x: 0, y: 0, width: 120, height: 5000 }, 1000).hidden).toBe(false);
  });

  it('is narrow under 220px of frame width', () => {
    expect(tagBox({ x: 0, y: 0, width: 200, height: 500 }, 1000).narrow).toBe(true);
  });
});

describe('resizeByCorner', () => {
  const start = { x: 100, y: 100, width: 1280 };

  it('moves the east edge and keeps the west one', () => {
    expect(resizeByCorner(start, 'se', 50)).toEqual({ x: 100, y: 100, width: 1330 });
    expect(resizeByCorner(start, 'ne', -80)).toEqual({ x: 100, y: 100, width: 1200 });
  });

  it('keeps the east edge still from the west', () => {
    expect(resizeByCorner(start, 'nw', 50)).toEqual({ x: 150, y: 100, width: 1230 });
    expect(resizeByCorner(start, 'sw', -50)).toEqual({ x: 50, y: 100, width: 1330 });
  });

  it('clamps to 320 and 10000 and pins the far edge', () => {
    expect(resizeByCorner(start, 'nw', 5000)).toEqual({ x: 1060, y: 100, width: 320 });
    expect(resizeByCorner(start, 'se', 99999)).toMatchObject({ width: 10000 });
  });
});

describe('clampZoom', () => {
  it('keeps a zoom between the bounds', () => {
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(0)).toBe(0.02);
  });
});

// Bug: the wheel scrolls a frame or zooms the whole hub page instead of the canvas. Tier: Medium.
describe('wheelEffect', () => {
  const turn = { deltaX: 12, deltaY: 40, deltaMode: 0, zoomGesture: false };

  it('pans the canvas against the wheel', () => {
    expect(wheelEffect(turn)).toEqual({ kind: 'pan', dx: -12, dy: -40 });
  });

  it('zooms with Ctrl, ⌘ or a pinch: in on a negative delta, out on a positive one', () => {
    const zoomIn = wheelEffect({ ...turn, deltaY: -100, zoomGesture: true });
    const zoomOut = wheelEffect({ ...turn, deltaY: 100, zoomGesture: true });
    expect(zoomIn.kind === 'zoom' && zoomIn.factor > 1).toBe(true);
    expect(zoomOut.kind === 'zoom' && zoomOut.factor < 1).toBe(true);
  });

  it('reads line and page deltas as pixels', () => {
    expect(wheelEffect({ ...turn, deltaX: 0, deltaY: 3, deltaMode: 1 })).toEqual({
      kind: 'pan',
      dx: -0,
      dy: -48,
    });
    expect(wheelEffect({ ...turn, deltaX: 0, deltaY: 1, deltaMode: 2 })).toEqual({
      kind: 'pan',
      dx: -0,
      dy: -400,
    });
  });
});
