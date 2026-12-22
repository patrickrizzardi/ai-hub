import { buildToolbar } from './toolbar';
import type { ToolName } from './toolbar';
import { isRedrawing } from './markEdit';
import { canAdd } from './layerView';
import type { LayerContext } from './types';

const TOOL_KEYS: Record<string, ToolName> = {
  v: 'interact',
  o: 'circle',
  a: 'arrow',
  f: 'freehand',
  c: 'pin',
};

const pickTool = (context: LayerContext, picked: ToolName): void => {
  context.state.tool = picked;
  context.actions.render();
};

const typingTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export const attachTools = (context: LayerContext): void => {
  if (!canAdd(context)) {
    context.elements.toolsRow.hidden = true;
    return;
  }
  context.state.toolbar = buildToolbar(
    context.elements.toolsRow,
    (picked) => pickTool(context, picked),
    'Draw on the page, then write what you mean. The owner sees each mark as soon as you save it.',
  );
  document.addEventListener('keydown', (event) => {
    const picked = TOOL_KEYS[event.key.toLowerCase()];
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (
      picked !== undefined &&
      !modified &&
      !typingTarget(event.target) &&
      context.state.draft === null &&
      !isRedrawing(context) &&
      canAdd(context)
    ) {
      pickTool(context, picked);
    }
  });
};
