import type { CSSProperties, PointerEvent, ReactElement } from 'react';
import { useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import type { MarkShape } from '../api/types';
import type { MarkTool, Point } from '../logic/marks';
import { badgeOf, boxOf, shapeFromDrag, STROKE_STEP } from '../logic/marks';

/** One mark as the overlay draws it. */
export interface DrawnMark {
  readonly key: string;
  readonly number: number;
  readonly shape: MarkShape;
  /** The version tag of a mark from an earlier version ("v2"); null for this version's. */
  readonly earlierTag: string | null;
  readonly selected: boolean;
  readonly outsideTag: string | null;
  readonly guestTag?: boolean;
  /** Not saved yet: dotted. */
  readonly draft: boolean;
  readonly replaced?: boolean;
}

const ARROWHEAD = 13;
const ARROWHEAD_SPREAD = 2.6;
const MIN_RADIUS = 6;

/** The attributes one pass of the pen puts on a shape. */
interface PenLook {
  readonly className: string;
  readonly strokeWidth: number;
  readonly strokeDasharray?: string;
}

/** How a mark's pen is drawn: its width, and a dash for a mark that is dimmed or not saved yet. */
interface Pen {
  readonly outside: boolean;
  readonly muted: boolean;
  readonly width: number;
  readonly dash: string | undefined;
}

/** Pen over its dark halo, so a stroke holds on a white page and on a dark one. */
const Stroke = ({
  pen,
  children,
}: {
  readonly pen: Pen;
  readonly children: (look: PenLook) => ReactElement;
}): ReactElement => (
  <>
    {children({
      className: 'fill-none stroke-halo [stroke-linecap:round] [stroke-linejoin:round]',
      strokeWidth: 6,
    })}
    {children({
      className: cx(
        'fill-none [stroke-linecap:round] [stroke-linejoin:round]',
        pen.muted && 'stroke-dim',
        !pen.muted && (pen.outside ? 'stroke-mark-ext' : 'stroke-mark'),
      ),
      strokeWidth: pen.width,
      ...(pen.dash === undefined ? {} : { strokeDasharray: pen.dash }),
    })}
  </>
);

const pathOf = (points: ReadonlyArray<Point>): string =>
  points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`).join(' ');

const pinFill = (pen: Pen): string => {
  if (pen.muted) return 'fill-dim';
  return pen.outside ? 'fill-mark-ext' : 'fill-mark';
};

const Body = ({ shape, pen }: { readonly shape: MarkShape; readonly pen: Pen }): ReactElement => {
  const box = boxOf(shape.points);
  switch (shape.type) {
    case 'circle': {
      const rx = Math.max((box.right - box.left) / 2, MIN_RADIUS);
      const ry = Math.max((box.bottom - box.top) / 2, MIN_RADIUS);
      return (
        <Stroke pen={pen}>
          {(look) => (
            <ellipse
              {...look}
              cx={(box.left + box.right) / 2}
              cy={(box.top + box.bottom) / 2}
              rx={rx}
              ry={ry}
            />
          )}
        </Stroke>
      );
    }
    case 'arrow': {
      const tail = shape.points[0] ?? { x: box.left, y: box.top };
      const head = shape.points.at(-1) ?? tail;
      const angle = Math.atan2(head.y - tail.y, head.x - tail.x);
      const wing = (turn: number): string =>
        `${head.x + ARROWHEAD * Math.cos(angle + turn)} ${head.y + ARROWHEAD * Math.sin(angle + turn)}`;
      const d = `M${tail.x} ${tail.y} L${head.x} ${head.y} M${wing(ARROWHEAD_SPREAD)} L${head.x} ${head.y} L${wing(-ARROWHEAD_SPREAD)}`;
      return <Stroke pen={pen}>{(look) => <path {...look} d={d} />}</Stroke>;
    }
    case 'freehand':
      return <Stroke pen={pen}>{(look) => <path {...look} d={pathOf(shape.points)} />}</Stroke>;
    case 'pin':
    default: {
      const [tip] = shape.points;
      const point = tip ?? { x: box.left, y: box.top };
      const d = `M${point.x} ${point.y} l-6 -9 h12 z`;
      return (
        <>
          <path d={d} className="fill-mark stroke-halo stroke-2 [stroke-linejoin:round]" />
          <path d={d} className={pinFill(pen)} />
        </>
      );
    }
  }
};

/** Dotted while a mark is not saved, dashed once it belongs to an earlier version, else solid. */
const dashOf = (mark: DrawnMark): string | undefined => {
  if (mark.draft || mark.replaced === true) {
    return '2 5';
  }
  return mark.earlierTag === null ? undefined : '6 5';
};

const Badge = ({
  mark,
  onSelect,
}: {
  readonly mark: DrawnMark;
  readonly onSelect: (key: string) => void;
}): ReactElement => {
  const at = badgeOf(mark.shape);
  return (
    <g
      role="button"
      tabIndex={-1}
      aria-label={`Mark ${mark.number}`}
      className="pointer-events-auto cursor-pointer"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => onSelect(mark.key)}
    >
      {mark.outsideTag === null ? (
        <>
          {mark.selected ? (
            <circle cx={at.x} cy={at.y} r={14} className="fill-none stroke-mark stroke-2" />
          ) : null}
          <circle cx={at.x} cy={at.y} r={10.5} className="fill-mark stroke-halo stroke-2" />
        </>
      ) : (
        <>
          {mark.selected ? (
            <rect
              x={at.x - 14}
              y={at.y - 14}
              width={28}
              height={28}
              rx={5}
              className="fill-none stroke-mark-ext stroke-2"
            />
          ) : null}
          <rect
            x={at.x - 10.5}
            y={at.y - 10.5}
            width={21}
            height={21}
            rx={3}
            className="fill-mark-ext stroke-halo stroke-2"
          />
        </>
      )}
      <text
        x={at.x}
        y={at.y + 0.5}
        textAnchor="middle"
        dominantBaseline="central"
        className={cx(
          'font-mono text-[11px] font-bold',
          mark.outsideTag === null ? 'fill-on-mark' : 'fill-on-mark-ext',
        )}
      >
        {mark.number}
      </text>
      {mark.outsideTag === null ? null : (
        <>
          <rect
            x={at.x + 13}
            y={at.y - 8}
            width={8 + 8 * (mark.outsideTag.length + (mark.guestTag === true ? 1 : 0))}
            height={16}
            rx={2}
            className={cx(
              'fill-halo',
              mark.guestTag === true && 'stroke-mark-ext [stroke-dasharray:2_2]',
            )}
          />
          <text
            x={at.x + 17}
            y={at.y}
            dominantBaseline="central"
            className="fill-mark-ext font-mono text-[10px] font-semibold"
          >
            {mark.outsideTag}
            {mark.guestTag === true ? <tspan className="fill-prose font-medium">?</tspan> : null}
          </text>
        </>
      )}
      {mark.earlierTag === null ? null : (
        <>
          <rect x={at.x + 13} y={at.y - 8} width={24} height={16} rx={2} className="fill-halo" />
          <text
            x={at.x + 16}
            y={at.y}
            dominantBaseline="central"
            className="fill-mark font-mono text-[10px] font-semibold"
          >
            {mark.earlierTag}
          </text>
        </>
      )}
    </g>
  );
};

interface MarkOverlayProps {
  readonly marks: ReadonlyArray<DrawnMark>;
  /** Interact lets every pointer through to the artifact; a pen tool takes it. */
  readonly tool: MarkTool;
  /** A mark was just drawn and waits for its comment: another stroke starts nothing. */
  readonly locked: boolean;
  readonly onShape: (shape: MarkShape) => void;
  readonly onSelect: (key: string) => void;
  /** The pointer went down on the overlay while locked: the open comment is dropped. */
  readonly onLockedPointer: () => void;
  /** The page's scroll in the overlay's box, in page px, so a mark at page pixels lines up. */
  readonly scroll: Point;
  /** Wheel over the overlay while a pen tool holds the pointer: the page scrolls instead. */
  readonly onWheel: (deltaX: number, deltaY: number) => void;
  /**
   * Screen px per page px: 1 in Tabs, the column's scale in Side by side. Marks are stored in page
   * px and drawn here at screen size, so pen width and badges stay the same size at any scale
   * while the points move with it.
   */
  readonly scale: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}

const scaleShape = (shape: MarkShape, scale: number): MarkShape => ({
  ...shape,
  points: shape.points.map((point) => ({ x: point.x * scale, y: point.y * scale })),
});

/**
 * The marks over one frame, drawn at the frame's page pixels scaled to the column. With Interact the overlay ignores
 * the pointer (only a mark's number badge is clickable), so clicks, typing, scrolling and hovers
 * reach the artifact; a pen tool takes the pointer and turns a drag into a mark.
 */
export const MarkOverlay = ({
  marks,
  tool,
  locked,
  onShape,
  onSelect,
  onLockedPointer,
  scroll,
  onWheel,
  scale,
  className,
  style,
}: MarkOverlayProps): ReactElement => {
  const svg = useRef<SVGSVGElement>(null);
  const points = useRef<Array<Point>>([]);
  const [live, setLive] = useState<MarkShape | null>(null);
  const drawing = tool !== 'interact';

  const pointOf = (event: PointerEvent): Point => {
    const box = svg.current?.getBoundingClientRect();
    return {
      x: (event.clientX - (box?.left ?? 0)) / scale + scroll.x,
      y: (event.clientY - (box?.top ?? 0)) / scale + scroll.y,
    };
  };

  const draw = (): MarkShape | null => {
    if (tool === 'interact') {
      return null;
    }
    const [first] = points.current;
    return first === undefined ? null : { type: tool, points: [...points.current] };
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>): void => {
    if (!drawing || event.button !== 0) {
      return;
    }
    if (locked) {
      onLockedPointer();
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    points.current = [pointOf(event)];
    setLive(draw());
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>): void => {
    const [first] = points.current;
    if (first === undefined || tool === 'interact') {
      return;
    }
    const next = pointOf(event);
    if (tool === 'freehand') {
      const last = points.current.at(-1) ?? first;
      if (Math.hypot(next.x - last.x, next.y - last.y) >= STROKE_STEP) {
        points.current.push(next);
      }
    } else {
      points.current = [first, next];
    }
    setLive(draw());
  };
  const finish = (event: PointerEvent<SVGSVGElement>, cancelled: boolean): void => {
    if (points.current.length === 0 || tool === 'interact') {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const shape = cancelled ? null : shapeFromDrag(tool, points.current);
    points.current = [];
    setLive(null);
    if (shape !== null) {
      onShape(shape);
    }
  };

  const drawn: ReadonlyArray<DrawnMark> =
    live === null
      ? marks
      : [
          ...marks,
          {
            key: 'live',
            number: 0,
            shape: live,
            earlierTag: null,
            outsideTag: null,
            selected: false,
            draft: true,
          },
        ];

  return (
    <svg
      ref={svg}
      aria-hidden={drawing ? undefined : true}
      role={drawing ? 'application' : undefined}
      aria-label={drawing ? 'Drawing surface for marks' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, false)}
      onPointerCancel={(event) => finish(event, true)}
      onWheel={(event) => {
        if (drawing) {
          onWheel(event.deltaX, event.deltaY);
        }
      }}
      style={style}
      className={cx(
        'absolute overflow-visible',
        drawing ? 'pointer-events-auto cursor-crosshair touch-none' : 'pointer-events-none',
        className,
      )}
    >
      <g transform={`translate(${-scroll.x * scale} ${-scroll.y * scale})`}>
        {drawn.map((placed) => {
          const mark = { ...placed, shape: scaleShape(placed.shape, scale) };
          return (
            <g key={mark.key} className={cx(mark.earlierTag !== null && 'opacity-50')}>
              <Body
                shape={mark.shape}
                pen={{
                  outside: mark.outsideTag !== null,
                  muted: mark.replaced === true,
                  width: mark.selected ? 3.5 : 2.5,
                  dash: dashOf(mark),
                }}
              />
              {mark.key === 'live' || mark.replaced === true ? null : (
                <Badge mark={mark} onSelect={onSelect} />
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
};
