import type { CSSProperties, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { Point } from './routing';
import { pathData } from './paths';

export interface DrawnPath {
  readonly id: string;
  readonly kind: 'delegate' | 'consult';
  readonly pts: ReadonlyArray<Point>;
  /** Red: the line being dragged out would be refused. A line with no clean route is not red. */
  readonly bad?: boolean;
  readonly selected?: boolean;
  /** A line still being dragged out: it takes no clicks and has no start dot. */
  readonly preview?: boolean;
  /** Not an editable line of the chart: it is drawn but cannot be clicked. */
  readonly inert?: boolean;
  /**
   * How the line reads against the selection on a live view: `traced` is on the path being
   * followed (heavier), `dimmed` is off it, `finished` is a line whose session is done (half faded).
   */
  readonly tone?: 'traced' | 'dimmed' | 'finished';
  /** The line draws itself in once, from its start to its head, as it first appears. */
  readonly drawIn?: boolean;
}

interface LineLayerProps {
  readonly paths: ReadonlyArray<DrawnPath>;
  /** A click on a line. */
  readonly onSelect?: (id: string) => void;
}

interface HeadProps {
  readonly id: string;
  readonly kind: 'delegate' | 'consult';
  readonly bad: boolean;
}

/* The arrowhead of one kind and colour: a solid triangle for delegate, an open chevron for consult. */
const Head = ({ id, kind, bad }: HeadProps): ReactElement =>
  kind === 'delegate' ? (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX="10"
      refY="5"
      markerWidth="9"
      markerHeight="9"
      markerUnits="userSpaceOnUse"
      orient="auto"
    >
      <path d="M0 1L10 5L0 9z" className={bad ? 'fill-crit' : 'fill-line-delegate'} />
    </marker>
  ) : (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX="8"
      refY="5"
      markerWidth="9"
      markerHeight="9"
      markerUnits="userSpaceOnUse"
      orient="auto"
    >
      <path
        d="M1.5 1.5L8 5L1.5 8.5"
        fill="none"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={bad ? 'stroke-crit' : 'stroke-line-consult'}
      />
    </marker>
  );

/*
 * Weights follow the zoom: below 100% a line keeps at least its 100% width on screen, so a
 * zoomed-out chart still reads. `--ls` is set on the world layer by the canvas.
 */
const dashes = {
  consult: '[stroke-dasharray:calc(6px*var(--ls,1))_calc(4px*var(--ls,1))]',
  refused: '[stroke-dasharray:calc(4px*var(--ls,1))_calc(4px*var(--ls,1))]',
};

const widthOf = (line: DrawnPath): string => {
  if (line.selected === true) {
    return '[stroke-width:calc(3.25px*var(--ls,1))]';
  }
  if (line.tone === 'traced') {
    return '[stroke-width:calc(3px*var(--ls,1))]';
  }
  if (line.preview === true) {
    return '[stroke-width:calc(2px*var(--ls,1))]';
  }
  return '[stroke-width:calc(1.5px*var(--ls,1))] group-hover/line:[stroke-width:calc(2.25px*var(--ls,1))]';
};

const fades = { dimmed: 'opacity-25', finished: 'opacity-50' };

/** The path's length in world units, for the stroke that draws it in (a little over, so the end lands). */
const lengthOf = (pts: ReadonlyArray<Point>): number =>
  pts.reduce(
    (sum, point, index) =>
      sum +
      (index === 0
        ? 0
        : Math.abs(point[0] - (pts[index - 1]?.[0] ?? 0)) +
          Math.abs(point[1] - (pts[index - 1]?.[1] ?? 0))),
    0,
  ) *
    1.04 +
  4;

const dashOf = (line: DrawnPath): string => {
  const bad = line.bad === true;
  if (line.kind === 'consult' && !bad) {
    return dashes.consult;
  }
  return bad && line.preview === true ? dashes.refused : '';
};

/**
 * The lines of a canvas: delegate lines blue and solid with a solid head, consult lines purple and
 * dashed with an open chevron, and a start dot on each. The colour says the kind and the dashes say
 * it a second time. Each line has a wide transparent path under it to click.
 */
export const LineLayer = ({ paths, onSelect }: LineLayerProps): ReactElement => (
  <svg
    className="pointer-events-none absolute top-0 left-0 h-px w-px overflow-visible"
    aria-hidden="true"
  >
    <defs>
      <Head id="org-head-delegate" kind="delegate" bad={false} />
      <Head id="org-head-consult" kind="consult" bad={false} />
      <Head id="org-head-bad-delegate" kind="delegate" bad />
      <Head id="org-head-bad-consult" kind="consult" bad />
    </defs>
    {paths.map((line) => {
      const d = pathData(line.pts, 6);
      const [start] = line.pts;
      const bad = line.bad === true;
      const delegate = line.kind === 'delegate';
      let stroke = delegate ? 'stroke-line-delegate' : 'stroke-line-consult';
      if (bad) {
        stroke = 'stroke-crit';
      }
      let dot = bad ? 'fill-crit' : 'fill-line-delegate';
      if (!delegate) {
        // a consult line starts on a hollow dot
        dot = 'fill-region [stroke-width:calc(1.5px*var(--ls,1))]';
      }
      return (
        <g
          key={line.id}
          data-line={line.id}
          className={cx(
            'group/line',
            line.tone === undefined || line.tone === 'traced' ? '' : fades[line.tone],
          )}
        >
          {line.preview === true || line.inert === true ? null : (
            <path
              d={d}
              fill="none"
              className="[pointer-events:stroke] cursor-pointer stroke-transparent [stroke-width:calc(14px*var(--ls,1))]"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => onSelect?.(line.id)}
            />
          )}
          <path
            d={d}
            fill="none"
            strokeLinejoin="round"
            strokeLinecap="round"
            markerEnd={`url(#org-head-${bad ? 'bad-' : ''}${line.kind})`}
            style={
              line.drawIn === true ? ({ '--len': lengthOf(line.pts) } as CSSProperties) : undefined
            }
            className={cx(
              stroke,
              dashOf(line),
              widthOf(line),
              line.drawIn === true && 'animate-line-draw',
            )}
          />
          {line.preview === true || start === undefined ? null : (
            <circle
              cx={start[0]}
              cy={start[1]}
              r={delegate ? 2.6 : 3}
              className={cx(dot, !delegate && stroke)}
            />
          )}
        </g>
      );
    })}
  </svg>
);
