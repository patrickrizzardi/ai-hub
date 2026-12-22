import type { PagePoint, PageShape } from './geometry';

export type MarksSetting = 'hidden' | 'read' | 'write';

export type MarkAuthor = 'owner' | 'verified' | 'guest';

export interface ListedMark {
  source: 'owner' | 'external';
  author: MarkAuthor;
  authorName: string | null;
  mine: boolean;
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

const originOf = (
  source: unknown,
  author: unknown,
): Pick<ListedMark, 'source' | 'author'> | null => {
  if (source !== 'owner' && source !== 'external') {
    return null;
  }
  if (author !== 'owner' && author !== 'verified' && author !== 'guest') {
    return null;
  }
  return (source === 'owner') === (author === 'owner') ? { source, author } : null;
};

const parseListedMark = (item: unknown, frameCount: number): ListedMark | null => {
  if (!isRecord(item)) {
    return null;
  }
  const { email, number, frame, comment } = item;
  const origin = originOf(item['source'], item['author']);
  const shape = parseShape(item['shape']);
  const validFrame =
    typeof frame === 'number' && Number.isInteger(frame) && frame >= 1 && frame <= frameCount;
  if (origin === null || typeof comment !== 'string' || !validFrame || shape === null) {
    return null;
  }
  return {
    ...origin,
    authorName: typeof item['authorName'] === 'string' ? item['authorName'] : null,
    mine: item['mine'] === true,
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
