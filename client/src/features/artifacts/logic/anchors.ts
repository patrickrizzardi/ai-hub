import type { ArtifactMark, MarkShape } from '../api/types';
import type { Point } from './marks';

/** A mark whose element the page is asked to find again; `id` is the mark's id. */
export interface WatchedMark {
  readonly id: number;
  readonly selector: string;
  readonly snippet: string;
}

/**
 * The marks the page can find an element for: those drawn with an anchor and with the selector and
 * snippet that name the element. A mark without them stays at its page px. O(n) time and memory.
 */
export const watchedOf = (marks: ReadonlyArray<ArtifactMark>): Array<WatchedMark> =>
  marks.flatMap((mark) =>
    mark.shape.anchor !== undefined && mark.elementSelector !== null && mark.elementSnippet !== null
      ? [{ id: mark.id, selector: mark.elementSelector, snippet: mark.elementSnippet }]
      : [],
  );

/**
 * The shape moved by how far its element's top-left has moved since the mark was drawn. A shape
 * with no anchor, or whose element was not found (`current` undefined), is returned as it is.
 * O(n) in the points.
 */
export const shiftShape = (shape: MarkShape, current: Point | undefined): MarkShape => {
  const { anchor } = shape;
  if (anchor === undefined || current === undefined) {
    return shape;
  }
  const moveX = current.x - anchor.x;
  const moveY = current.y - anchor.y;
  if (moveX === 0 && moveY === 0) {
    return shape;
  }
  return {
    ...shape,
    points: shape.points.map((point) => ({ x: point.x + moveX, y: point.y + moveY })),
    anchor: current,
  };
};
