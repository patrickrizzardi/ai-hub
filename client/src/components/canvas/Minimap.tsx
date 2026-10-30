import type { PointerEvent, ReactElement } from 'react';
import { useRef } from 'react';

import { cx } from '@/lib/cx';

import type { MapFrame, Rect, Size, View } from './view';
import { mapFrame, viewRect } from './view';

/** What an item's rectangle is filled with on the minimap (cyan, dim cyan, amber, red, grey). */
export type MapTone = 'on' | 'run' | 'wait' | 'warn' | 'crit' | 'faint';

const mapFills: Record<MapTone, string> = {
  on: 'fill-acc',
  run: 'fill-acc',
  wait: 'fill-acc-deep',
  warn: 'fill-warn',
  crit: 'fill-crit',
  faint: 'fill-faint',
};

export interface CanvasItem extends Rect {
  /** `on` fills the item cyan: the selection. A live view colours each item by its state. */
  readonly tone?: MapTone;
  /** Counts toward what Fit and the minimap frame, but is not drawn on the minimap. */
  readonly frameOnly?: boolean;
  /** Outlined on the minimap: the picked item on a view that colours by state. */
  readonly picked?: boolean;
}

const MAP: Size = { w: 200, h: 132 };

interface MinimapProps {
  readonly items: ReadonlyArray<CanvasItem>;
  readonly view: View;
  readonly size: Size;
  /** Centres the canvas on a world point. */
  readonly onCenter: (worldX: number, worldY: number) => void;
}

/**
 * The whole chart at a glance, with the visible area outlined. Press or drag to move the view. The
 * map holds its scale while it is being dragged, so the outline follows the pointer.
 */
export const Minimap = ({ items, view, size, onCenter }: MinimapProps): ReactElement => {
  const visible = viewRect(view, size);
  const frozen = useRef<MapFrame | null>(null);
  const grab = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const frame = frozen.current ?? mapFrame(items, visible, MAP);

  const toWorld = (event: PointerEvent<HTMLDivElement>, at: MapFrame): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: at.bx + (event.clientX - box.left - at.ox) / at.s,
      y: at.by + (event.clientY - box.top - at.oy) / at.s,
    };
  };
  const move = (event: PointerEvent<HTMLDivElement>): void => {
    const held = grab.current;
    const at = frozen.current;
    if (held === null || at === null || held.id !== event.pointerId) {
      return;
    }
    const point = toWorld(event, at);
    onCenter(point.x - held.dx, point.y - held.dy);
  };
  const end = (event: PointerEvent<HTMLDivElement>): void => {
    if (grab.current?.id === event.pointerId) {
      grab.current = null;
      frozen.current = null;
    }
  };

  return (
    <div
      data-canvas-control
      role="img"
      aria-label="Minimap of the whole chart"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        frozen.current = frame;
        const point = toWorld(event, frame);
        const inside =
          point.x >= visible.x &&
          point.x <= visible.x + visible.w &&
          point.y >= visible.y &&
          point.y <= visible.y + visible.h;
        grab.current = {
          id: event.pointerId,
          dx: inside ? point.x - (visible.x + visible.w / 2) : 0,
          dy: inside ? point.y - (visible.y + visible.h / 2) : 0,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        move(event);
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      className="absolute right-3 bottom-3 z-20 h-[132px] w-[200px] cursor-pointer touch-none overflow-hidden rounded-control bg-rail ring-1 ring-line-solid ring-inset max-sm:hidden"
    >
      <svg
        viewBox={`0 0 ${MAP.w} ${MAP.h}`}
        className="absolute inset-0 size-full"
        aria-hidden="true"
      >
        {items
          .filter((item) => item.frameOnly !== true)
          .map((item, index) => (
            <rect
              key={index}
              className={cx(
                item.tone === undefined ? 'fill-hover' : mapFills[item.tone],
                item.picked === true && 'stroke-fg [stroke-width:1.5]',
              )}
              x={(item.x - frame.bx) * frame.s + frame.ox}
              y={(item.y - frame.by) * frame.s + frame.oy}
              width={Math.max(2, item.w * frame.s)}
              height={Math.max(2, item.h * frame.s)}
              rx={1}
            />
          ))}
      </svg>
      <div
        className="absolute cursor-grab bg-acc-soft ring-1 ring-acc ring-inset"
        style={{
          left: (visible.x - frame.bx) * frame.s + frame.ox,
          top: (visible.y - frame.by) * frame.s + frame.oy,
          width: visible.w * frame.s,
          height: visible.h * frame.s,
        }}
      />
    </div>
  );
};
