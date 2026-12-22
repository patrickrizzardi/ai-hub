import { shapeFromDrag } from './geometry';
import type { PagePoint, PageShape } from './geometry';
import { openDraft, sendToFrame } from './layerDraft';
import { isRedrawing, takeRedrawShape } from './markEdit';
import { renderInkNow } from './layerRender';
import { currentFrame, isDrawing, layoutScale } from './layerView';
import type { LayerContext } from './types';

const pagePointOf = (context: LayerContext, event: PointerEvent): PagePoint => {
  const rect = context.elements.ink.getBoundingClientRect();
  const scale = layoutScale(context);
  const scroll = context.frames.scrolls[currentFrame(context) - 1] ?? { x: 0, y: 0 };
  return {
    x: (event.clientX - rect.left) / scale + scroll.x,
    y: (event.clientY - rect.top) / scale + scroll.y,
  };
};

const finishedShape = (context: LayerContext, last: PagePoint): PageShape | null => {
  const { stroke } = context.state;
  if (stroke === null) {
    return null;
  }
  const first = stroke.points[0] ?? last;
  const points = {
    freehand: [...stroke.points, last],
    pin: [first],
    circle: [first, last],
    arrow: [first, last],
  }[stroke.type];
  return shapeFromDrag(stroke.type, points);
};

const growStroke = (context: LayerContext, point: PagePoint): void => {
  const { stroke } = context.state;
  const last = stroke?.points[stroke.points.length - 1];
  if (stroke === null || last === undefined) {
    return;
  }
  if (stroke.type !== 'freehand') {
    stroke.points = [stroke.points[0] ?? point, point];
  } else if (
    Math.hypot(point.x - last.x, point.y - last.y) * layoutScale(context) >=
    context.limits.strokeStep
  ) {
    stroke.points.push(point);
  }
};

export const attachDrawing = (context: LayerContext, removeLayer: () => void): void => {
  const { ink } = context.elements;
  ink.addEventListener('pointerdown', (event) => {
    const { tool, draft } = context.state;
    if (!isDrawing(context) || draft !== null || event.button !== 0 || tool === 'interact') {
      return;
    }
    event.preventDefault();
    ink.setPointerCapture(event.pointerId);
    context.state.stroke = { type: tool, points: [pagePointOf(context, event)] };
  });
  ink.addEventListener('pointermove', (event) => {
    if (context.state.stroke !== null) {
      growStroke(context, pagePointOf(context, event));
      renderInkNow(context);
    }
  });
  ink.addEventListener('pointerup', (event) => {
    const shape = finishedShape(context, pagePointOf(context, event));
    context.state.stroke = null;
    if (shape === null) {
      renderInkNow(context);
    } else if (isRedrawing(context)) {
      takeRedrawShape(context, currentFrame(context), shape);
    } else {
      openDraft(context, currentFrame(context), shape, removeLayer);
    }
  });
  ink.addEventListener('pointercancel', () => {
    context.state.stroke = null;
    renderInkNow(context);
  });
  ink.addEventListener(
    'wheel',
    (event) => {
      if (isDrawing(context)) {
        event.preventDefault();
        const scale = layoutScale(context);
        sendToFrame(context, currentFrame(context), {
          type: 'scrollBy',
          x: event.deltaX / scale,
          y: event.deltaY / scale,
        });
      }
    },
    { passive: false },
  );
};
