import type { PointerEvent, ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactFrame } from '../../api/types';
import type { Corner, Placement } from '../../logic/boardView';
import { tagBox } from '../../logic/boardView';
import { MarkBadge } from '../Atoms';

const TAG_HEIGHT = 22;
const corners: ReadonlyArray<{ corner: Corner; left: boolean; top: boolean }> = [
  { corner: 'nw', left: true, top: true },
  { corner: 'ne', left: false, top: true },
  { corner: 'sw', left: true, top: false },
  { corner: 'se', left: false, top: false },
];

interface FrameChromeProps {
  readonly frame: ArtifactFrame;
  /** The frame's rectangle on screen. */
  readonly rect: Placement;
  readonly canvasWidth: number;
  /** The world size shown in the readout while selected. */
  readonly size: { readonly width: number; readonly height: number };
  readonly selected: boolean;
  readonly unsent: number;
  /** Moving and resizing are desktop only. */
  readonly editable: boolean;
  readonly onSelect: () => void;
  readonly onMoveStart: (event: PointerEvent) => void;
  readonly onResizeStart: (corner: Corner, event: PointerEvent) => void;
}

/**
 * What sits over a frame at screen size whatever the zoom (docs/mockups/artifact-boards.html): its
 * label tag, which is also the drag handle, and, once selected, the outline, four corner handles
 * (they change the frame's width; its height is its page's) and the size readout.
 */
export const FrameChrome = ({
  frame,
  rect,
  canvasWidth,
  size,
  selected,
  unsent,
  editable,
  onSelect,
  onMoveStart,
  onResizeStart,
}: FrameChromeProps): ReactElement => {
  const tag = tagBox(rect, canvasWidth);
  return (
    <>
      {tag.hidden ? null : (
        <div
          role="button"
          tabIndex={0}
          title={frame.label}
          aria-pressed={selected}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            onSelect();
            if (editable) {
              onMoveStart(event);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect();
            }
          }}
          style={{ left: tag.left, top: rect.y - TAG_HEIGHT - 2, width: tag.width }}
          className={cx(
            'absolute z-[3] flex h-[22px] min-w-0 items-center gap-1.5 px-0.5 text-small leading-none font-medium whitespace-nowrap select-none',
            editable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
            selected ? 'text-acc' : 'text-dim hover:text-fg',
          )}
        >
          <Icon name={frame.kind === 'html' ? 'html' : 'markdown'} size={13} />
          <span className="min-w-0 truncate">{frame.label}</span>
          {unsent > 0 ? (
            <span className="ml-auto inline-flex flex-none items-center gap-[5px] text-mark">
              <MarkBadge number={unsent} />
              {tag.narrow ? null : 'not sent'}
            </span>
          ) : null}
        </div>
      )}
      {selected ? (
        <>
          <div
            aria-hidden="true"
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
            className="pointer-events-none absolute z-[2] shadow-[0_0_0_2px_var(--color-acc)]"
          />
          {editable
            ? corners.map(({ corner, left, top }) => (
                <div
                  key={corner}
                  role="presentation"
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    onResizeStart(corner, event);
                  }}
                  style={{
                    left: rect.x + (left ? 0 : rect.width) - 5,
                    top: rect.y + (top ? 0 : rect.height) - 5,
                  }}
                  className={cx(
                    'absolute z-[3] size-2.5 touch-none bg-fg shadow-[0_0_0_1.5px_var(--color-acc)]',
                    corner === 'nw' || corner === 'se'
                      ? 'cursor-nwse-resize'
                      : 'cursor-nesw-resize',
                  )}
                />
              ))
            : null}
          <span
            style={{ left: rect.x + rect.width / 2, top: rect.y + rect.height + 8 }}
            className="pointer-events-none absolute z-[3] -translate-x-1/2 rounded-chip bg-acc px-1.5 py-1 font-mono text-small leading-none whitespace-nowrap text-on-acc"
          >
            {Math.round(size.width)} × {Math.round(size.height)}
          </span>
        </>
      ) : null}
    </>
  );
};
