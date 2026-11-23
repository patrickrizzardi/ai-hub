import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
  ArtifactFramePatchSchema,
  ArtifactMarkInputSchema,
  FRAME_GAP,
  FRAME_WIDTH_DEFAULT,
  FRAME_WIDTH_MAX,
  FRAME_WIDTH_MIN,
  patchFrameLayout,
  placeNewFrame,
} from './Artifact';

describe('placeNewFrame', () => {
  test('puts the first frame at the origin with the default width', () => {
    expect(placeNewFrame([])).toEqual({ x: 0, y: 0, width: FRAME_WIDTH_DEFAULT });
  });

  test('puts a frame right of the rightmost one, level with it, with the gap between', () => {
    const placed = placeNewFrame([
      { x: 0, y: 0, width: 400 },
      { x: 500, y: 30, width: 600 },
    ]);
    expect(placed).toEqual({ x: 1100 + FRAME_GAP, y: 30, width: FRAME_WIDTH_DEFAULT });
  });

  test('lets each wanted field win on its own', () => {
    const placed = placeNewFrame([{ x: 0, y: 0, width: 400 }], { width: 500, y: -10 });
    expect(placed).toEqual({ x: 400 + FRAME_GAP, y: -10, width: 500 });
  });
});

describe('patchFrameLayout', () => {
  test('keeps the fields the patch leaves out', () => {
    expect(patchFrameLayout({ x: 1, y: 2, width: 400 }, { x: 9 })).toEqual({
      x: 9,
      y: 2,
      width: 400,
    });
  });
});

describe('ArtifactFramePatchSchema', () => {
  test('refuses an empty patch', () => {
    expect(v.safeParse(ArtifactFramePatchSchema, {}).success).toBe(false);
  });

  test('refuses a width outside the bounds and an unknown field', () => {
    expect(v.safeParse(ArtifactFramePatchSchema, { width: FRAME_WIDTH_MIN - 1 }).success).toBe(
      false,
    );
    expect(v.safeParse(ArtifactFramePatchSchema, { width: FRAME_WIDTH_MAX + 1 }).success).toBe(
      false,
    );
    expect(v.safeParse(ArtifactFramePatchSchema, { height: 500 }).success).toBe(false);
  });

  test('accepts a finite negative coordinate and refuses a non-finite one', () => {
    expect(v.safeParse(ArtifactFramePatchSchema, { x: -50 }).success).toBe(true);
    expect(v.safeParse(ArtifactFramePatchSchema, { y: Number.POSITIVE_INFINITY }).success).toBe(
      false,
    );
  });
});

describe('ArtifactMarkInputSchema', () => {
  const markInput = {
    version: 1,
    frameId: '6f1c3a52-0b0e-4f1e-8d5e-0c6f2f0f1a11',
    shape: { type: 'pin', points: [{ x: 1, y: 2 }] },
  };

  test('requires a frame id that is a uuid', () => {
    expect(v.safeParse(ArtifactMarkInputSchema, markInput).success).toBe(true);
    expect(v.safeParse(ArtifactMarkInputSchema, { ...markInput, frameId: undefined }).success).toBe(
      false,
    );
    expect(v.safeParse(ArtifactMarkInputSchema, { ...markInput, frameId: 'abc' }).success).toBe(
      false,
    );
  });
});
