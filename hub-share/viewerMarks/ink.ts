import { badgeText, badgeWord } from './badgeNumbers';
import type { Badge } from './badgeNumbers';
import { makeSvgElement } from './dom';
import type { PagePoint, PageShape } from './geometry';
import { arrowPath, badgeOf, boxOf, polylinePath } from './geometry';

export interface InkMark {
  key: string;
  badge: Badge;
  outside: boolean;
  unchecked: boolean;
  initials: string;
  shape: PageShape;
  selected: boolean;
  draft: boolean;
  old: boolean;
}

export interface InkView {
  scroll: PagePoint;
  scale: number;
  onSelect: (key: string) => void;
}

const OWNER_COLOUR = '#ff5cc8';
const OUTSIDE_COLOUR = '#c6ef3e';
const OLD_COLOUR = '#8b9199';
const HALO = 'rgba(10,11,13,.85)';

const drawPen = (
  group: Element,
  shape: PageShape,
  look: { colour: string; width: number; dash: string },
): void => {
  const box = boxOf(shape.points);
  const common: Record<string, string | number> = {
    fill: 'none',
    stroke: look.colour,
    'stroke-width': look.width,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };
  if (look.dash !== '') {
    common['stroke-dasharray'] = look.dash;
  }
  if (shape.type === 'circle') {
    makeSvgElement(
      'ellipse',
      {
        ...common,
        cx: (box.left + box.right) / 2,
        cy: (box.top + box.bottom) / 2,
        rx: Math.max((box.right - box.left) / 2, 6),
        ry: Math.max((box.bottom - box.top) / 2, 6),
      },
      group,
    );
  } else if (shape.type === 'arrow') {
    makeSvgElement('path', { ...common, d: arrowPath(shape) }, group);
  } else {
    makeSvgElement('path', { ...common, d: polylinePath(shape.points) }, group);
  }
};

const drawBadge = (
  group: Element,
  mark: InkMark,
  at: PagePoint,
  onSelect: (key: string) => void,
): void => {
  const { outside } = mark;
  const colour = outside ? OUTSIDE_COLOUR : OWNER_COLOUR;
  const badge = makeSvgElement(
    'g',
    { class: 'badge', role: 'button', tabindex: -1, 'aria-label': `Mark ${badgeWord(mark.badge)}` },
    group,
  );
  badge.addEventListener('click', () => onSelect(mark.key));
  badge.addEventListener('pointerdown', (event) => event.stopPropagation());
  if (mark.selected) {
    makeSvgElement(
      outside ? 'rect' : 'circle',
      outside
        ? {
            x: at.x - 14,
            y: at.y - 14,
            width: 28,
            height: 28,
            rx: 4,
            fill: 'none',
            stroke: colour,
            'stroke-width': 2,
          }
        : { cx: at.x, cy: at.y, r: 14, fill: 'none', stroke: colour, 'stroke-width': 2 },
      badge,
    );
  }
  makeSvgElement(
    outside ? 'rect' : 'circle',
    outside
      ? {
          x: at.x - 10.5,
          y: at.y - 10.5,
          width: 21,
          height: 21,
          rx: 3,
          fill: colour,
          stroke: HALO,
          'stroke-width': 2,
        }
      : { cx: at.x, cy: at.y, r: 10.5, fill: colour, stroke: HALO, 'stroke-width': 2 },
    badge,
  );
  const textLook = { 'font-family': 'Geist Mono,ui-monospace,monospace', 'font-weight': 700 };
  makeSvgElement(
    'text',
    {
      ...textLook,
      x: at.x,
      y: at.y + 0.5,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      'font-size': 11,
      fill: outside ? '#161c02' : '#1a0614',
    },
    badge,
  ).textContent = badgeText(mark.badge);
  if (mark.outside) {
    makeSvgElement(
      'rect',
      {
        x: at.x + 13,
        y: at.y - 8,
        width: mark.unchecked ? 34 : 22,
        height: 16,
        rx: 2,
        fill: HALO,
        ...(mark.unchecked ? { stroke: colour, 'stroke-width': 1, 'stroke-dasharray': '2 2' } : {}),
      },
      badge,
    );
    const initialsText = makeSvgElement(
      'text',
      {
        ...textLook,
        x: at.x + 17,
        y: at.y,
        'dominant-baseline': 'central',
        'font-size': 10,
        fill: colour,
      },
      badge,
    );
    initialsText.textContent = mark.initials;
    if (mark.unchecked) {
      makeSvgElement('tspan', { fill: '#c3c8ce', 'font-weight': 500 }, initialsText).textContent =
        '?';
    }
  }
};

const markColour = (mark: InkMark): string => {
  if (mark.old) {
    return OLD_COLOUR;
  }
  return mark.outside ? OUTSIDE_COLOUR : OWNER_COLOUR;
};

const drawMark = (svg: SVGSVGElement, mark: InkMark, view: InkView): void => {
  const toScreen = (point: PagePoint): PagePoint => ({
    x: (point.x - view.scroll.x) * view.scale,
    y: (point.y - view.scroll.y) * view.scale,
  });
  const colour = markColour(mark);
  const screenShape: PageShape = { type: mark.shape.type, points: mark.shape.points.map(toScreen) };
  const group = makeSvgElement('g', {}, svg);
  if (screenShape.type === 'pin') {
    const tip = screenShape.points[0] ?? { x: 0, y: 0 };
    makeSvgElement(
      'path',
      {
        d: `M${tip.x} ${tip.y} l-6 -9 h12 z`,
        fill: colour,
        stroke: HALO,
        'stroke-width': 2,
        'stroke-linejoin': 'round',
      },
      group,
    );
  } else {
    drawPen(group, screenShape, { colour: HALO, width: 6, dash: '' });
    drawPen(group, screenShape, { colour, width: 2.5, dash: mark.draft || mark.old ? '2 5' : '' });
  }
  if (!mark.old) {
    drawBadge(group, mark, toScreen(badgeOf(mark.shape)), view.onSelect);
  }
};

export const renderInk = (
  svg: SVGSVGElement,
  marks: ReadonlyArray<InkMark>,
  view: InkView,
): void => {
  svg.replaceChildren();
  for (const mark of marks) {
    drawMark(svg, mark, view);
  }
};
