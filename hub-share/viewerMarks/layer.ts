import { reportFailure } from './dom';
import { createLayerContext } from './layerContext';
import { attachDrawing } from './layerDraw';
import { closeDraft } from './layerDraft';
import { attachFrameMessages, goToFrame, selectMark } from './layerFrames';
import { loadMarks } from './layerMarks';
import { renderChrome, renderInkNow } from './layerRender';
import { attachTools } from './layerTools';
import { applyLayout } from './layerView';
import { attachEditKeys } from './markEdit';
import type { LayerContext } from './types';

const removeLayer = (context: LayerContext): void => {
  const { elements, frames, state } = context;
  state.removed = true;
  state.marksOn = false;
  elements.toggle.remove();
  elements.panel.remove();
  elements.toolsRow.remove();
  elements.ink.remove();
  for (const link of frames.tabLinks) {
    link.querySelector('i')?.remove();
  }
  elements.who.replaceChildren(...context.viewOnlyNodes.map((node) => node.cloneNode(true)));
  applyLayout(context);
};

const wireActions = (context: LayerContext): (() => void) => {
  const remove = (): void => removeLayer(context);
  context.actions.render = (): void => renderChrome(context);
  context.actions.selectMark = (key: string): void => selectMark(context, key);
  context.actions.goToFrame = (frame: number): void => goToFrame(context, frame);
  context.actions.reload = (done?: () => void): void => {
    loadMarks(context, remove)
      .catch(reportFailure)
      .finally(() => done?.());
  };
  return remove;
};

export const startMarkLayer = (): void => {
  const context = createLayerContext();
  const remove = wireActions(context);
  const { elements, frames } = context;
  elements.toggle.addEventListener('click', () => {
    context.state.marksOn = !context.state.marksOn;
    if (!context.state.marksOn) {
      closeDraft(context);
    }
    applyLayout(context);
    renderChrome(context);
  });
  attachTools(context);
  attachEditKeys(context);
  attachDrawing(context, remove);
  attachFrameMessages(context);
  new MutationObserver(() => renderChrome(context)).observe(elements.framesBox, {
    attributes: true,
    attributeFilter: ['class'],
    subtree: true,
  });
  new ResizeObserver(() => {
    applyLayout(context);
    renderInkNow(context);
  }).observe(elements.stage);
  window.addEventListener('focus', () => {
    if (context.state.draft === null) {
      context.actions.reload();
    }
  });
  applyLayout(context);
  renderChrome(context);
  context.actions.reload();
  frames.iframes.forEach((frame) => frame.setAttribute('tabindex', '-1'));
};
