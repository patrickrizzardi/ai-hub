import type { PagePoint } from './geometry';
import { badgeOf } from './geometry';
import { anchorsOfMessage, watchFrame } from './layerAnchors';
import { sendToFrame } from './layerDraft';
import { renderInkNow } from './layerRender';
import { shownMarks } from './layerMarks';
import { currentFrame } from './layerView';
import type { LayerContext } from './types';

export const goToFrame = (context: LayerContext, frame: number): void => {
  context.frames.tabLinks[frame - 1]?.click();
};

export const selectMark = (context: LayerContext, key: string): void => {
  const mark = shownMarks(context).find((candidate) => candidate.key === key);
  if (mark === undefined) {
    return;
  }
  context.state.selectedKey = key;
  if (mark.frame !== currentFrame(context)) {
    goToFrame(context, mark.frame);
  }
  const at = badgeOf(mark.shape);
  sendToFrame(context, mark.frame, {
    type: 'scrollTo',
    x: Math.max(0, at.x - context.limits.scrollMarginX),
    y: Math.max(0, at.y - context.limits.scrollMarginY),
  });
  context.actions.render();
};

const takeScroll = (
  context: LayerContext,
  frame: number,
  message: Record<string, unknown>,
): void => {
  const { scrollX, scrollY } = message;
  if (typeof scrollX !== 'number' || typeof scrollY !== 'number') {
    return;
  }
  if (!Number.isFinite(scrollX) || !Number.isFinite(scrollY)) {
    return;
  }
  context.frames.scrolls[frame] = { x: Math.max(0, scrollX), y: Math.max(0, scrollY) };
  if (context.frames.reported[frame] !== true) {
    context.frames.reported[frame] = true;
    watchFrame(context, frame + 1);
  }
  if (frame + 1 === currentFrame(context)) {
    renderInkNow(context);
  }
};

const takeElement = (context: LayerContext, message: Record<string, unknown>): void => {
  const { id, selector, snippet, anchor } = message;
  const settle = typeof id === 'number' ? context.waiting.get(id) : undefined;
  if (typeof id !== 'number' || settle === undefined) {
    return;
  }
  context.waiting.delete(id);
  settle({
    selector: typeof selector === 'string' ? selector.slice(0, 1000) : null,
    snippet: typeof snippet === 'string' ? snippet.slice(0, 200) : null,
    anchor: pointOf(anchor),
  });
};

const pointOf = (value: unknown): PagePoint | null => {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { x, y } = value as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : null;
};

const takeAnchors = (
  context: LayerContext,
  frame: number,
  message: Record<string, unknown>,
): void => {
  context.frames.anchors[frame] = anchorsOfMessage(message);
  if (frame + 1 === currentFrame(context)) {
    renderInkNow(context);
  }
};

export const attachFrameMessages = (context: LayerContext): void => {
  window.addEventListener('message', (event) => {
    const frame = context.frames.iframes.findIndex(
      (candidate) => candidate.contentWindow === event.source,
    );
    if (frame < 0 || typeof event.data !== 'object' || event.data === null) {
      return;
    }
    const message = event.data as Record<string, unknown>;
    if (message['type'] === 'scroll') {
      takeScroll(context, frame, message);
    } else if (message['type'] === 'element') {
      takeElement(context, message);
    } else if (message['type'] === 'anchors') {
      takeAnchors(context, frame, message);
    }
  });
};
