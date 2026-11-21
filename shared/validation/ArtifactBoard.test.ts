import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  BOARD_FRAME_DEFAULT_HEIGHT,
  BOARD_FRAME_DEFAULT_WIDTH,
  BOARD_FRAME_GAP,
  FramePatchSchema,
  patchPlacement,
  placeNewFrame,
} from './ArtifactBoard';

describe('placeNewFrame', () => {
  test('puts the first frame at the origin at the default size', () => {
    expect(placeNewFrame([])).toEqual({
      x: 0,
      y: 0,
      width: BOARD_FRAME_DEFAULT_WIDTH,
      height: BOARD_FRAME_DEFAULT_HEIGHT,
    });
  });

  test('goes right of the frame whose right edge is furthest, level with it, with the gap', () => {
    const placed = placeNewFrame([
      { x: 0, y: 0, width: 1280, height: 800 },
      { x: -2000, y: 500, width: 300, height: 300 },
      { x: 1400, y: 90, width: 400, height: 250 },
    ]);
    expect(placed.x).toBe(1400 + 400 + BOARD_FRAME_GAP);
    expect(placed.y).toBe(90);
  });

  test('a wide frame that starts left of another still counts by its right edge', () => {
    const placed = placeNewFrame([
      { x: 0, y: 7, width: 5000, height: 300 },
      { x: 3000, y: 9, width: 300, height: 300 },
    ]);
    expect(placed.x).toBe(5000 + BOARD_FRAME_GAP);
    expect(placed.y).toBe(7);
  });

  test('a field the caller gives wins, each on its own, and 0 is a value', () => {
    const frames = [{ x: 100, y: 50, width: 1000, height: 800 }];
    expect(placeNewFrame(frames, { x: 0, width: 400 })).toEqual({
      x: 0,
      y: 50,
      width: 400,
      height: BOARD_FRAME_DEFAULT_HEIGHT,
    });
  });
});

describe('patchPlacement', () => {
  test('changes only the named fields', () => {
    expect(patchPlacement({ x: 1, y: 2, width: 300, height: 400 }, { y: 0, width: 500 })).toEqual({
      x: 1,
      y: 0,
      width: 500,
      height: 400,
    });
  });
});

describe('FramePatchSchema', () => {
  const accepts = (input: unknown): boolean => v.safeParse(FramePatchSchema, input).success;

  test('needs at least one field and refuses unknown ones', () => {
    expect(accepts({})).toBe(false);
    expect(accepts({ z: 1 })).toBe(false);
    expect(accepts({ x: -5.5 })).toBe(true);
  });

  test('keeps the size within 200 to 10000 and every number finite', () => {
    expect(accepts({ width: 199 })).toBe(false);
    expect(accepts({ width: 200, height: 10_000 })).toBe(true);
    expect(accepts({ height: 10_001 })).toBe(false);
    expect(accepts({ x: Number.POSITIVE_INFINITY })).toBe(false);
    expect(accepts({ y: Number.NaN })).toBe(false);
    expect(accepts({ x: '3' })).toBe(false);
  });
});
