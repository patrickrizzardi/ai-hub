import type { ArtifactMark, MarkShape } from '../api/types';
import type { Point } from './marks';

export interface WatchedMark {
  readonly id: number;
  readonly selector: string;
  readonly snippet: string;
}

export const watchedOf = (marks: ReadonlyArray<ArtifactMark>): Array<WatchedMark> =>
  marks.flatMap((mark) =>
    mark.shape.anchor !== undefined && mark.elementSelector !== null && mark.elementSnippet !== null
      ? [{ id: mark.id, selector: mark.elementSelector, snippet: mark.elementSnippet }]
      : [],
  );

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
