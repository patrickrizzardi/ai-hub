import { describe, expect, it } from 'bun:test';

import type { ArtifactMark } from '../api/types';
import { shiftShape, watchedOf } from './anchors';

const circle = {
  type: 'circle' as const,
  points: [
    { x: 1, y: 2 },
    { x: 30, y: 40 },
  ],
};
const anchored = { ...circle, anchor: { x: 100, y: 50 } };

// Bug: a centred page moves under a mark drawn at another window width, so the mark floats off its
// target. Tier: High (a mark's place is how the owner's feedback is read).
describe('shiftShape', () => {
  it('moves every point by how far the element moved and keeps the new place as the anchor', () => {
    expect(shiftShape(anchored, { x: 40, y: 70 })).toEqual({
      type: 'circle',
      points: [
        { x: -59, y: 22 },
        { x: -30, y: 60 },
      ],
      anchor: { x: 40, y: 70 },
    });
  });

  it('leaves a mark with no anchor, or whose element was not found, where it was drawn', () => {
    expect(shiftShape(circle, { x: 40, y: 70 })).toBe(circle);
    expect(shiftShape(anchored, undefined)).toBe(anchored);
    expect(shiftShape(anchored, { x: 100, y: 50 })).toBe(anchored);
  });
});

describe('watchedOf', () => {
  const markOf = (overrides: Partial<ArtifactMark>): ArtifactMark =>
    ({
      id: 1,
      shape: anchored,
      elementSelector: 'h2.ph',
      elementSnippet: 'Insights',
      ...overrides,
    }) as ArtifactMark;

  it('asks the page only for marks that have an anchor, a selector and a snippet', () => {
    expect(
      watchedOf([
        markOf({}),
        markOf({ id: 2, shape: circle }),
        markOf({ id: 3, elementSelector: null }),
        markOf({ id: 4, elementSnippet: null }),
      ]),
    ).toEqual([{ id: 1, selector: 'h2.ph', snippet: 'Insights' }]);
  });
});
