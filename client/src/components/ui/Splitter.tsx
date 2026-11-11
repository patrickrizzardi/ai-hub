import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';
import { useRef } from 'react';

import { cx } from '@/lib/cx';
import type { SplitLimits, SplitSpec } from '@/lib/splitter';
import { dragSplit, keySplit } from '@/lib/splitter';

interface SplitterProps {
  /** Names the bar for a screen reader: "Resize the agent list". */
  readonly 'aria-label': string;
  /** `horizontal` sits between a pane above and one below; `vertical` between left and right. */
  readonly orientation: SplitSpec['orientation'];
  /** `forward` grows the pane as the bar moves down or right; `backward` as it moves up or left. */
  readonly grows: SplitSpec['grows'];
  /** The pane's size now, in pixels, already within `limits`. */
  readonly size: number;
  readonly limits: SplitLimits;
  /** What one arrow-key press moves, in pixels. */
  readonly step?: number;
  readonly onSizeChange: (size: number) => void;
  /** A double-click puts the pane back to its default size; left out, a double-click does nothing. */
  readonly onReset?: () => void;
  /** Where the bar sits, such as an absolute edge. */
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number>>;
}

const shapes = {
  horizontal: { bar: 'h-[9px] cursor-ns-resize', mark: 'h-[3px] w-10' },
  vertical: { bar: 'w-[9px] cursor-ew-resize', mark: 'h-10 w-[3px]' },
} as const;

/**
 * A bar that resizes the pane beside it: drag it, or focus it and use the arrow keys along its
 * axis, Home for the smallest size and End for the largest. A double-click resets the pane when
 * `onReset` is given. The size it reports is always within `limits`.
 */
export const Splitter = ({
  orientation,
  grows,
  size,
  limits,
  step = 24,
  onSizeChange,
  onReset,
  className,
  style,
  'aria-label': label,
}: SplitterProps): ReactElement => {
  const spec: SplitSpec = { orientation, grows, limits, step };
  const drag = useRef<{ readonly at: number; readonly size: number } | null>(null);
  const along = (event: PointerEvent<HTMLDivElement>): number =>
    orientation === 'horizontal' ? event.clientY : event.clientX;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = keySplit(event.key, size, spec);
    if (next !== null) {
      event.preventDefault();
      onSizeChange(next);
    }
  };
  const stop = (): void => {
    drag.current = null;
  };
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={Math.max(limits.min, limits.max)}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        drag.current = { at: along(event), size };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current !== null) {
          onSizeChange(dragSplit(drag.current.size, along(event) - drag.current.at, spec));
        }
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      {...(onReset === undefined ? {} : { onDoubleClick: onReset })}
      className={cx(
        'group grid flex-none touch-none place-items-center focus-visible:outline-1 focus-visible:outline-acc',
        shapes[orientation].bar,
        className,
      )}
      {...(style === undefined ? {} : { style })}
    >
      <span
        className={cx(
          'rounded-chip bg-line-solid group-hover:bg-faint group-focus-visible:bg-acc',
          shapes[orientation].mark,
        )}
      />
    </div>
  );
};
