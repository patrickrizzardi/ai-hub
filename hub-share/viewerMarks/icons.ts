import { makeSvgElement } from './dom';

export type IconName =
  | 'pencil'
  | 'trash'
  | 'check'
  | 'undo'
  | 'warn'
  | 'x'
  | 'copy'
  | 'circle'
  | 'arrow'
  | 'freehand'
  | 'pin'
  | 'info'
  | 'user'
  | 'guest'
  | 'shield';

type Part = [string, Record<string, string | number>];

const STROKE = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 };

const PARTS: Record<IconName, Array<Part>> = {
  pencil: [
    ['path', { ...STROKE, d: 'M10.5 2.5l3 3-8 8H2.5v-3zM9 4l3 3', 'stroke-linejoin': 'round' }],
  ],
  trash: [
    [
      'path',
      { ...STROKE, 'stroke-width': 1.3, d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9' },
    ],
  ],
  undo: [
    [
      'path',
      {
        ...STROKE,
        d: 'M5 3 2 6l3 3M2 6h7a4 4 0 0 1 0 8H6',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  warn: [
    [
      'path',
      {
        ...STROKE,
        d: 'M8 2 14.5 13.5h-13z M8 6.5v3.2M8 11.6v.1',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      },
    ],
  ],
  x: [
    ['circle', { ...STROKE, cx: 8, cy: 8, r: 6 }],
    [
      'path',
      { ...STROKE, fill: 'none', d: 'm5.8 5.8 4.4 4.4m0-4.4-4.4 4.4', 'stroke-linecap': 'round' },
    ],
  ],
  copy: [
    ['rect', { ...STROKE, 'stroke-width': 1.3, x: 5, y: 5, width: 8.5, height: 8.5, rx: 1 }],
    ['path', { ...STROKE, 'stroke-width': 1.3, d: 'M3 10.5V3h7.5' }],
  ],
  check: [
    ['path', { ...STROKE, 'stroke-width': 1.6, d: 'm3 8.5 3 3 7-7', 'stroke-linecap': 'round' }],
  ],
  circle: [['ellipse', { ...STROKE, cx: 8, cy: 8, rx: 6, ry: 4.5 }]],
  arrow: [['path', { ...STROKE, d: 'M3 13 13 3M7 3h6v6', 'stroke-linecap': 'round' }]],
  freehand: [['path', { ...STROKE, d: 'M2 11c2-5 4-5 5-2s3 3 7-4', 'stroke-linecap': 'round' }]],
  pin: [['path', { d: 'M8 14 3.5 6.5h9z', fill: 'currentColor' }]],
  info: [
    ['circle', { ...STROKE, cx: 8, cy: 8, r: 6 }],
    ['path', { ...STROKE, d: 'M8 7.2v4M8 4.9v.1', 'stroke-width': 1.6, 'stroke-linecap': 'round' }],
  ],
  user: [
    ['circle', { ...STROKE, cx: 8, cy: 5.5, r: 2.6, 'stroke-linecap': 'round' }],
    [
      'path',
      { ...STROKE, d: 'M2.8 14c.6-2.8 2.6-4.3 5.2-4.3s4.6 1.5 5.2 4.3', 'stroke-linecap': 'round' },
    ],
  ],
  guest: [
    ['circle', { ...STROKE, cx: 6, cy: 5.5, r: 2.5, 'stroke-linecap': 'round' }],
    [
      'path',
      {
        ...STROKE,
        d: 'M1.8 13.8c.6-2.7 2.2-4.1 4.2-4.1 1 0 1.9.3 2.6.9',
        'stroke-linecap': 'round',
      },
    ],
    [
      'path',
      {
        ...STROKE,
        d: 'M11 9.4a1.6 1.6 0 1 1 2.2 1.5c-.5.2-.7.6-.7 1.1M12.5 14v.1',
        'stroke-linecap': 'round',
      },
    ],
  ],
  shield: [
    [
      'path',
      {
        ...STROKE,
        d: 'M8 1.8 13 3.6v4c0 3.2-2.2 5.4-5 6.6-2.8-1.2-5-3.4-5-6.6v-4z',
        'stroke-linejoin': 'round',
      },
    ],
    ['path', { ...STROKE, d: 'm5.7 8 1.6 1.6 3-3.2', 'stroke-linejoin': 'round' }],
  ],
};

export const makeIcon = (name: IconName, parent: Element): SVGElement => {
  const icon = makeSvgElement(
    'svg',
    { class: 'ico', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    parent,
  );
  for (const [tag, attributes] of PARTS[name]) {
    makeSvgElement(tag, attributes, icon);
  }
  return icon;
};
