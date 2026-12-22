import type { PagePoint, PageShape } from './geometry';
import type { LayerContext } from './types';

export const shiftShape = (shape: PageShape, current: PagePoint | undefined): PageShape => {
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
    type: shape.type,
    points: shape.points.map((point) => ({ x: point.x + moveX, y: point.y + moveY })),
    anchor: current,
  };
};

export const watchFrame = (context: LayerContext, frame: number): void => {
  const marks = context.state.listed.flatMap((mark, order) =>
    mark.frame === frame &&
    mark.shape.anchor !== undefined &&
    mark.elementSelector !== null &&
    mark.elementSnippet !== null
      ? [{ id: order, selector: mark.elementSelector, snippet: mark.elementSnippet }]
      : [],
  );
  context.frames.iframes[frame - 1]?.contentWindow?.postMessage({ type: 'watch', marks }, '*');
};

export const watchAllFrames = (context: LayerContext): void => {
  context.frames.iframes.forEach((_, order) => watchFrame(context, order + 1));
};

export const anchorsOfMessage = (message: Record<string, unknown>): Map<number, PagePoint> => {
  const anchors = new Map<number, PagePoint>();
  const { found } = message;
  if (!Array.isArray(found)) {
    return anchors;
  }
  for (const entry of found as Array<Record<string, unknown>>) {
    const { id, x, y } = entry;
    if (typeof id === 'number' && typeof x === 'number' && typeof y === 'number') {
      if (Number.isFinite(x) && Number.isFinite(y)) {
        anchors.set(id, { x, y });
      }
    }
  }
  return anchors;
};
