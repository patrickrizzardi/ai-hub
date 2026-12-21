import type { PagePoint, PageShape } from './geometry';
import { reportFailure } from './dom';
import type { LayerContext, ListedMark, MarksSetting, ShownMark } from './types';

interface ParsedList {
  setting: MarksSetting;
  marks: Array<ListedMark>;
}

const isRecord = (candidate: unknown): candidate is Record<string, unknown> =>
  typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate);

const parseShape = (value: unknown): PageShape | null => {
  if (!isRecord(value) || !Array.isArray(value['points'])) {
    return null;
  }
  const { type } = value;
  if (type !== 'circle' && type !== 'arrow' && type !== 'freehand' && type !== 'pin') {
    return null;
  }
  const points: Array<PagePoint> = [];
  for (const point of value['points'] as Array<unknown>) {
    if (!isRecord(point) || !Number.isFinite(point['x']) || !Number.isFinite(point['y'])) {
      return null;
    }
    points.push({ x: Number(point['x']), y: Number(point['y']) });
  }
  return points.length === 0 ? null : { type, points };
};

const parseListedMark = (item: unknown, frameCount: number): ListedMark | null => {
  if (!isRecord(item)) {
    return null;
  }
  const { source, email, number, frame, comment } = item;
  const shape = parseShape(item['shape']);
  const validFrame =
    typeof frame === 'number' && Number.isInteger(frame) && frame >= 1 && frame <= frameCount;
  if (
    (source !== 'owner' && source !== 'external') ||
    typeof comment !== 'string' ||
    !validFrame ||
    shape === null
  ) {
    return null;
  }
  return {
    source,
    email: typeof email === 'string' ? email : null,
    number: typeof number === 'number' ? number : null,
    frame,
    shape,
    comment,
  };
};

export const parseListed = (value: unknown, frameCount: number): ParsedList | null => {
  if (!isRecord(value) || !Array.isArray(value['marks'])) {
    return null;
  }
  const answered = value['setting'];
  if (answered !== 'read' && answered !== 'write') {
    return null;
  }
  const marks: Array<ListedMark> = [];
  for (const item of value['marks'] as Array<unknown>) {
    const mark = parseListedMark(item, frameCount);
    if (mark === null) {
      return null;
    }
    marks.push(mark);
  }
  return { setting: answered, marks };
};

export const shownMarks = (context: LayerContext): Array<ShownMark> => {
  const { listed } = context.state;
  let counted = Math.max(0, ...listed.map((mark) => mark.number ?? 0));
  return listed.map((mark, order) => {
    counted += mark.source === 'external' ? 1 : 0;
    return {
      ...mark,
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
  } catch (error) {
    reportFailure(error);
    state.load = 'failed';
  }
  context.actions.render();
};
