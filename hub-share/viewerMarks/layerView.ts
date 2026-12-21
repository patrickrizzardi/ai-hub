import { makeElement } from './dom';
import { fitScale } from './geometry';
import type { LayerContext } from './types';

export const currentFrame = (context: LayerContext): number => {
  const showing = context.frames.iframes.findIndex((frame) => frame.classList.contains('on'));
  return showing < 0 ? 1 : showing + 1;
};

export const canAdd = (context: LayerContext): boolean =>
  context.state.setting === 'write' && context.myEmail !== '';

export const layoutScale = (context: LayerContext): number =>
  context.state.marksOn
    ? fitScale(context.elements.framesBox.clientWidth, context.limits.nativeWidth)
    : 1;

export const frameDrawable = (context: LayerContext): boolean =>
  context.frames.drawable[currentFrame(context) - 1] === true;

export const isDrawing = (context: LayerContext): boolean =>
  context.state.marksOn &&
  canAdd(context) &&
  context.state.tool !== 'interact' &&
  frameDrawable(context);

const showScale = (stage: HTMLElement, scale: number): void => {
  const chip = stage.querySelector('.pct') ?? makeElement('span', 'pct', null, stage);
  chip.textContent = `${Math.round(scale * 100)}%`;
  chip.toggleAttribute('hidden', scale === 1);
};

export const applyLayout = (context: LayerContext): void => {
  const { stage, framesBox, ink } = context.elements;
  document.body.classList.toggle('marks-on', context.state.marksOn);
  if (!context.state.marksOn) {
    stage.style.height = '';
    for (const frame of context.frames.iframes) {
      frame.removeAttribute('style');
    }
    ink.replaceChildren();
    stage.querySelector('.pct')?.remove();
    return;
  }
  const scale = layoutScale(context);
  showScale(stage, scale);
  const wide = window.matchMedia('(min-width: 1024px)').matches;
  stage.style.height = wide ? '' : `${Math.round(context.limits.nativeHeight * scale)}px`;
  const boxHeight = wide ? stage.clientHeight : context.limits.nativeHeight * scale;
  for (const frame of context.frames.iframes) {
    frame.style.inset = 'auto';
    frame.style.left = '0';
    frame.style.top = '0';
    frame.style.width = `${framesBox.clientWidth / scale}px`;
    frame.style.height = `${boxHeight / scale}px`;
    frame.style.transformOrigin = '0 0';
    frame.style.transform = scale === 1 ? '' : `scale(${scale})`;
  }
};
