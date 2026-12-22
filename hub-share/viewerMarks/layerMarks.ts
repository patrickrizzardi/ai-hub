import { reportFailure } from './dom';
import { shiftShape } from './geometry';
import { watchAllFrames } from './layerAnchors';
import type { ParsedList } from './listParse';
import { parseListed } from './listParse';
import type { LayerContext, ShownMark } from './types';

export const shownMarks = (context: LayerContext): Array<ShownMark> => {
  const { listed } = context.state;
  let counted = Math.max(0, ...listed.map((mark) => mark.number ?? 0));
  return listed.map((mark, order) => {
    counted += mark.source === 'external' ? 1 : 0;
    return {
      ...mark,
      shape: shiftShape(mark.shape, context.frames.anchors[mark.frame - 1]?.get(order)),
      key: `m${order}`,
      badge: mark.source === 'owner' ? (mark.number ?? 0) : counted,
      mine: mark.email !== null && mark.email === context.myEmail,
    };
  });
};

export const nextBadge = (context: LayerContext): number =>
  Math.max(0, ...shownMarks(context).map((mark) => mark.badge)) + 1;

const fetchList = async (context: LayerContext): Promise<ParsedList | 'hidden'> => {
  const response = await fetch(context.marksAddress, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (response.status === 404) {
    return 'hidden';
  }
  const parsed = response.ok
    ? parseListed(await response.json(), context.frames.iframes.length)
    : null;
  if (parsed === null) {
    throw new Error(`The marks answered ${response.status}`);
  }
  return parsed;
};

export const loadMarks = async (context: LayerContext, removeLayer: () => void): Promise<void> => {
  const { state } = context;
  if (state.removed) {
    return;
  }
  if (state.load === 'failed') {
    state.load = 'loading';
    context.actions.render();
  }
  try {
    const answer = await fetchList(context);
    if (answer === 'hidden') {
      removeLayer();
      return;
    }
    state.listed = answer.marks;
    state.setting = answer.setting;
    state.load = 'ready';
    watchAllFrames(context);
  } catch (error) {
    reportFailure(error);
    state.load = 'failed';
  }
  context.actions.render();
};
