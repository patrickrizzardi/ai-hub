import type { ArtifactMark, MarkShape } from '../api/types';

/** The tools of the markup bar; Interact lets the pointer through to the artifact and draws nothing. */
export type MarkTool = 'interact' | 'circle' | 'arrow' | 'freehand' | 'pin';

export interface ToolInfo {
  readonly tool: MarkTool;
  readonly label: string;
  readonly key: string;
  readonly icon: 'pointer' | 'circle' | 'arrow' | 'freehand' | 'pin';
}

export const toolInfos: ReadonlyArray<ToolInfo> = [
  { tool: 'interact', label: 'Interact', key: 'V', icon: 'pointer' },
  { tool: 'circle', label: 'Circle', key: 'O', icon: 'circle' },
  { tool: 'arrow', label: 'Arrow', key: 'A', icon: 'arrow' },
  { tool: 'freehand', label: 'Freehand', key: 'F', icon: 'freehand' },
  { tool: 'pin', label: 'Comment', key: 'C', icon: 'pin' },
];

export const shapeNames: Record<MarkShape['type'], string> = {
  circle: 'Circle',
  arrow: 'Arrow',
  freehand: 'Freehand',
  pin: 'Comment',
};

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The smallest drag that makes a circle or an arrow, in artifact pixels; a click is no shape. */
const MIN_DRAG = 8;
/** A freehand stroke needs this many points. */
const MIN_STROKE_POINTS = 3;
/** The distance a freehand pointer must move before the next point is kept. */
export const STROKE_STEP = 3;

/** The box around a set of points. O(n) time. */
export const boxOf = (points: ReadonlyArray<Point>): Box => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
};

/**
 * The mark a finished drag makes, or null when it is too small to mean anything. A circle is its
 * drag corner to corner (the ellipse that fits), an arrow its tail then its head, a freehand
 * stroke its sampled points, a pin its one point.
 */
export const shapeFromDrag = (
  tool: MarkShape['type'],
  points: ReadonlyArray<Point>,
): MarkShape | null => {
  const [first] = points;
  const last = points.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  if (tool === 'pin') {
    return { type: 'pin', points: [first] };
  }
  const box = boxOf(points);
  if (tool === 'freehand') {
    const spread = Math.max(box.right - box.left, box.bottom - box.top);
    return points.length >= MIN_STROKE_POINTS && spread >= MIN_DRAG
      ? { type: 'freehand', points: [...points] }
      : null;
  }
  if (tool === 'arrow') {
    return Math.hypot(last.x - first.x, last.y - first.y) >= MIN_DRAG
      ? { type: 'arrow', points: [first, last] }
      : null;
  }
  return box.right - box.left >= MIN_DRAG && box.bottom - box.top >= MIN_DRAG
    ? { type: 'circle', points: [first, last] }
    : null;
};

/** The point the element under a mark is looked up at: a circle's centre, an arrow's tip, a pin's point. */
export const anchorOf = (shape: MarkShape): Point => {
  const box = boxOf(shape.points);
  if (shape.type === 'arrow') {
    return shape.points.at(-1) ?? { x: box.left, y: box.top };
  }
  if (shape.type === 'pin') {
    return { x: box.left, y: box.top };
  }
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
};

/** Where the mark's number badge sits: a circle's rim, an arrow's tail, a stroke's end, a pin's head. */
export const badgeOf = (shape: MarkShape): Point => {
  const box = boxOf(shape.points);
  const first = shape.points[0] ?? { x: box.left, y: box.top };
  if (shape.type === 'circle') {
    const rx = (box.right - box.left) / 2;
    const ry = (box.bottom - box.top) / 2;
    return {
      x: (box.left + box.right) / 2 + rx * 0.72,
      y: (box.top + box.bottom) / 2 - ry * 0.72,
    };
  }
  if (shape.type === 'arrow') {
    return { x: first.x + 4, y: first.y - 12 };
  }
  if (shape.type === 'freehand') {
    const end = shape.points.at(-1) ?? first;
    return { x: end.x + 14, y: end.y - 10 };
  }
  return { x: first.x, y: first.y - 22 };
};

export const unsentOf = (marks: ReadonlyArray<ArtifactMark>): Array<ArtifactMark> =>
  marks.filter((mark) => mark.change !== null);

export const isLive = (mark: ArtifactMark): boolean => mark.deletedAt === null;

export interface ChangeCounts {
  readonly new: number;
  readonly changed: number;
  readonly deleted: number;
}

export const changeCountsOf = (marks: ReadonlyArray<ArtifactMark>): ChangeCounts => ({
  new: marks.filter((mark) => mark.change === 'new').length,
  changed: marks.filter((mark) => mark.change === 'changed').length,
  deleted: marks.filter((mark) => mark.change === 'deleted').length,
});

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

export const sendLabelOf = (counts: ChangeCounts): string => {
  const kinds = (['new', 'changed', 'deleted'] as const).filter((kind) => counts[kind] > 0);
  const [only] = kinds;
  if (kinds.length === 1 && only !== undefined) {
    return `Send ${counts[only]} ${only} ${plural(counts[only], 'mark', 'marks')}`;
  }
  return `Send ${kinds.map((kind) => `${counts[kind]} ${kind}`).join(' · ')}`;
};

export const marksSentTextOf = (counts: ChangeCounts): string =>
  `Marks sent · ${(['new', 'changed', 'deleted'] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${counts[kind]} ${kind}`)
    .join(' · ')}`;

export const changesLabelOf = (counts: ChangeCounts): string => {
  const total = counts.new + counts.changed + counts.deleted;
  return `${total} ${plural(total, 'change', 'changes')}`;
};

export const isOutside = (mark: ArtifactMark): boolean => mark.source === 'external';

export const isGuest = (mark: ArtifactMark): boolean =>
  mark.source === 'external' && mark.authorEmail === null && mark.authorName !== null;

const outsideCountOf = (marks: ReadonlyArray<ArtifactMark>): number =>
  marks.filter(isOutside).length;

export const initialsOfEmail = (email: string): string => {
  const words = (email.split('@')[0] ?? '').split(/[._+-]+/u).filter((word) => word !== '');
  const first = words[0] ?? '';
  const second = words[1] ?? '';
  const letters = second === '' ? first.slice(0, 2) : first.slice(0, 1) + second.slice(0, 1);
  return letters.toUpperCase();
};

export const initialsOfMark = (mark: ArtifactMark): string =>
  isGuest(mark)
    ? [...(mark.authorName ?? '')].slice(0, 2).join('').toUpperCase()
    : initialsOfEmail(mark.authorEmail ?? '');

export interface MarkStanding {
  readonly live: ReadonlyArray<ArtifactMark>;
  readonly unsent: number;
  readonly outside: number;
  readonly guests: number;
  readonly earlier: number;
}

export const markStandingOf = (
  marks: ReadonlyArray<ArtifactMark>,
  version: number,
): MarkStanding => {
  const live = marks.filter(isLive);
  return {
    live,
    unsent: unsentOf(marks).length,
    outside: outsideCountOf(live),
    guests: live.filter(isGuest).length,
    earlier: live.filter((mark) => mark.version < version).length,
  };
};
