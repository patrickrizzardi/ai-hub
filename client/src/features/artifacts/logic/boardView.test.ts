import { describe, expect, it } from 'bun:test';

import type { Placement, Viewport } from './boardView';
import {
  fitAll,
  pageToScreen,
  resizeByCorner,
  screenRect,
  screenToPage,
  tagBox,
  visibleFrameIds,
  zoomAround,
} from './boardView';

const frame: Placement = { x: 400, y: -200, width: 1280, height: 800 };
const view: Viewport = { x: 120, y: 60, zoom: 0.5 };

describe('page and screen points', () => {
  it('maps a page point through the frame placement and the zoom', () => {
    expect(pageToScreen({ x: 100, y: 50 }, frame, view)).toEqual({ x: 370, y: -15 });
  });

  it('is undone by screenToPage at any zoom', () => {
    for (const zoom of [0.05, 0.3, 1, 2.5, 4]) {
      const zoomed = { x: -33, y: 71, zoom };
      const page = { x: 812.5, y: 301 };
      const back = screenToPage(pageToScreen(page, frame, zoomed), frame, zoomed);
      expect(back.x).toBeCloseTo(page.x, 6);
      expect(back.y).toBeCloseTo(page.y, 6);
    }
  });

  it('puts the frame corner where screenRect puts it', () => {
    const rect = screenRect(frame, view);
    expect(pageToScreen({ x: 0, y: 0 }, frame, view)).toEqual({ x: rect.x, y: rect.y });
  });
});

describe('zoomAround', () => {
  it('keeps the world point under the pointer still', () => {
    const anchor = { x: 300, y: 200 };
    const before = screenToPage(anchor, frame, view);
    const after = zoomAround(view, 2, anchor);
    const now = screenToPage(anchor, frame, after);
    expect(now.x).toBeCloseTo(before.x, 6);
    expect(now.y).toBeCloseTo(before.y, 6);
  });

  it('stops at 5% and 400%', () => {
    expect(zoomAround(view, 0.001, { x: 0, y: 0 }).zoom).toBe(0.05);
    expect(zoomAround(view, 99, { x: 0, y: 0 }).zoom).toBe(4);
  });
});

describe('visibleFrameIds', () => {
  const canvas = { width: 1000, height: 700 };
  const row = Array.from({ length: 12 }, (_, index) => ({
    id: `f${index}`,
    x: index * 1360,
    y: 0,
    width: 1280,
    height: 800,
  }));

  it('keeps only the frames that meet the canvas', () => {
    const ids = visibleFrameIds(row, { x: 0, y: 0, zoom: 0.5 }, canvas);
    expect([...ids]).toEqual(['f0', 'f1']);
  });

  it('follows a pan', () => {
    const ids = visibleFrameIds(row, { x: -1360 * 0.5 * 3, y: 0, zoom: 0.5 }, canvas);
    expect([...ids]).toEqual(['f3', 'f4']);
  });

  it('counts a frame touching the edge as off screen', () => {
    expect(
      visibleFrameIds(
        [{ id: 'a', x: 1000, y: 0, width: 200, height: 200 }],
        { x: 0, y: 0, zoom: 1 },
        canvas,
      ).size,
    ).toBe(0);
  });

  it('shows every frame when fit all zooms out to hold them', () => {
    const fit = fitAll(row, canvas);
    expect(visibleFrameIds(row, fit, canvas).size).toBe(12);
  });
});

describe('fitAll', () => {
  it('centres the frames and never zooms in past 100%', () => {
    const fit = fitAll([{ x: 0, y: 0, width: 200, height: 200 }], { width: 1000, height: 800 });
    expect(fit.zoom).toBe(1);
    expect(fit.x).toBe(400);
    expect(fit.y).toBe(300);
  });
});

describe('tagBox', () => {
  it('starts at the canvas edge when the frame runs off it', () => {
    const box = tagBox({ x: -300, y: 0, width: 800, height: 500 }, 1000, 1);
    expect(box.left).toBe(0);
    expect(box.width).toBe(500);
    expect(box.hidden).toBe(false);
  });

  it('hides with under 90px visible, and below 15% zoom', () => {
    expect(tagBox({ x: -750, y: 0, width: 800, height: 500 }, 1000, 1).hidden).toBe(true);
    expect(tagBox({ x: 0, y: 0, width: 800, height: 500 }, 1000, 0.1).hidden).toBe(true);
  });

  it('is narrow under 220px of frame width', () => {
    expect(tagBox({ x: 0, y: 0, width: 200, height: 500 }, 1000, 1).narrow).toBe(true);
  });
});

describe('resizeByCorner', () => {
  const start: Placement = { x: 100, y: 100, width: 400, height: 300 };

  it('moves the south-east corner and keeps the north-west one', () => {
    expect(resizeByCorner(start, 'se', 50, 20)).toEqual({
      x: 100,
      y: 100,
      width: 450,
      height: 320,
    });
  });

  it('keeps the opposite corner still from the north-west', () => {
    expect(resizeByCorner(start, 'nw', 50, 20)).toEqual({
      x: 150,
      y: 120,
      width: 350,
      height: 280,
    });
  });

  it('clamps to 200 and 10000 and pins the far edge', () => {
    expect(resizeByCorner(start, 'nw', 900, 900)).toEqual({
      x: 300,
      y: 200,
      width: 200,
      height: 200,
    });
    expect(resizeByCorner(start, 'se', 99999, 99999)).toMatchObject({
      width: 10000,
      height: 10000,
    });
  });
});
