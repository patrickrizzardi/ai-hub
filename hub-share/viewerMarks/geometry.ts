export interface PagePoint {
  x: number;
  y: number;
}

export type ShapeType = 'circle' | 'arrow' | 'freehand' | 'pin';

export interface PageShape {
  type: ShapeType;
  points: Array<PagePoint>;
  anchor?: PagePoint;
}

interface PointBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const boxOf = (points: ReadonlyArray<PagePoint>): PointBox => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
};

export const shapeFromDrag = (
  type: ShapeType,
  points: ReadonlyArray<PagePoint>,
): PageShape | null => {
  const smallestDrag = 8;
  const fewestStrokePoints = 3;
  const [first] = points;
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return null;
  if (type === 'pin') return { type: 'pin', points: [first] };
  const box = boxOf(points);
  if (type === 'freehand') {
    const spread = Math.max(box.right - box.left, box.bottom - box.top);
    return points.length >= fewestStrokePoints && spread >= smallestDrag
      ? { type: 'freehand', points: [...points] }
      : null;
  }
  if (type === 'arrow') {
    return Math.hypot(last.x - first.x, last.y - first.y) >= smallestDrag
      ? { type: 'arrow', points: [first, last] }
      : null;
  }
  return box.right - box.left >= smallestDrag && box.bottom - box.top >= smallestDrag
    ? { type: 'circle', points: [first, last] }
    : null;
};

export const thinPoints = (points: ReadonlyArray<PagePoint>, most: number): Array<PagePoint> => {
  if (points.length <= most) return [...points];
  const kept: Array<PagePoint> = [];
  for (let slot = 0; slot < most; slot += 1) {
    const source = points[Math.round((slot * (points.length - 1)) / (most - 1))];
    if (source !== undefined) kept.push(source);
  }
  return kept;
};

export const anchorOf = (shape: PageShape): PagePoint => {
  const box = boxOf(shape.points);
  const last = shape.points[shape.points.length - 1];
  if (shape.type === 'arrow' && last !== undefined) return last;
  if (shape.type === 'pin') return { x: box.left, y: box.top };
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
};

export const badgeOf = (shape: PageShape): PagePoint => {
  const box = boxOf(shape.points);
  const first = shape.points[0] ?? { x: box.left, y: box.top };
  if (shape.type === 'circle') {
    const radiusX = (box.right - box.left) / 2;
    const radiusY = (box.bottom - box.top) / 2;
    return {
      x: (box.left + box.right) / 2 + radiusX * 0.72,
      y: (box.top + box.bottom) / 2 - radiusY * 0.72,
    };
  }
  if (shape.type === 'arrow') return { x: first.x + 4, y: first.y - 12 };
  if (shape.type === 'freehand') {
    const end = shape.points[shape.points.length - 1] ?? first;
    return { x: end.x + 14, y: end.y - 10 };
  }
  return { x: first.x, y: first.y - 22 };
};

export const shiftShape = (shape: PageShape, current: PagePoint | undefined): PageShape => {
  const { anchor } = shape;
  if (anchor === undefined || current === undefined) {
    return shape;
  }
  const moveX = current.x - anchor.x;
  const moveY = current.y - anchor.y;
  if (moveX === 0 && moveY === 0) {
    return shape;
  }
  return {
    type: shape.type,
    points: shape.points.map((point) => ({ x: point.x + moveX, y: point.y + moveY })),
    anchor: current,
  };
};

export const fitScale = (boxWidth: number, pageWidth: number): number =>
  boxWidth > 0 ? Math.min(1, boxWidth / pageWidth) : 1;

export const initialsOf = (email: string): string => {
  const name = email.split('@')[0] ?? '';
  const words = name.split(/[._+-]+/u).filter((word) => word !== '');
  const first = words[0] ?? '';
  const second = words[1] ?? '';
  const letters = second === '' ? first.slice(0, 2) : first.slice(0, 1) + second.slice(0, 1);
  return letters.toUpperCase();
};

export const arrowPath = (shape: PageShape): string => {
  const arrowhead = 13;
  const spread = 2.6;
  const tail = shape.points[0] ?? { x: 0, y: 0 };
  const head = shape.points[shape.points.length - 1] ?? tail;
  const angle = Math.atan2(head.y - tail.y, head.x - tail.x);
  const wing = (turn: number): string =>
    `${head.x + arrowhead * Math.cos(angle + turn)} ${head.y + arrowhead * Math.sin(angle + turn)}`;
  return `M${tail.x} ${tail.y} L${head.x} ${head.y} M${wing(spread)} L${head.x} ${head.y} L${wing(-spread)}`;
};

export const polylinePath = (points: ReadonlyArray<PagePoint>): string =>
  points.map((point, order) => `${order === 0 ? 'M' : 'L'}${point.x} ${point.y}`).join(' ');
