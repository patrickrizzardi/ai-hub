import type { PagePoint, PageShape } from './geometry';

export type MarksSetting = 'hidden' | 'read' | 'write';

export interface ListedMark {
  source: 'owner' | 'external';
  email: string | null;
  id: string | null;
  number: number | null;
  frame: number;
  shape: PageShape;
  comment: string;
  elementSelector: string | null;
  elementSnippet: string | null;
  editedAt: string | null;
  editedByOwner: boolean;
}

export interface ParsedList {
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
  if (points.length === 0) {
    return null;
  }
  const { anchor } = value;
  if (anchor === undefined) {
    return { type, points };
  }
  return isRecord(anchor) && Number.isFinite(anchor['x']) && Number.isFinite(anchor['y'])
    ? { type, points, anchor: { x: Number(anchor['x']), y: Number(anchor['y']) } }
    : null;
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
    id: typeof item['id'] === 'string' ? item['id'] : null,
    number: typeof number === 'number' ? number : null,
    frame,
    shape,
    comment,
    elementSelector: typeof item['elementSelector'] === 'string' ? item['elementSelector'] : null,
    elementSnippet: typeof item['elementSnippet'] === 'string' ? item['elementSnippet'] : null,
    editedAt: typeof item['editedAt'] === 'string' ? item['editedAt'] : null,
    editedByOwner: item['editedByOwner'] === true,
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
