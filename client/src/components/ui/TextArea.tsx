import type { ComponentProps, KeyboardEvent, PointerEvent, ReactElement } from 'react';
import { useRef, useState } from 'react';

import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import { fieldSurface } from './TextInput';

/** What one arrow-key press on the grip adds or removes. */
export const gripKeyStep = 24;

interface TextAreaProps extends Omit<ComponentProps<'textarea'>, 'style'> {
  /** Height the box starts at, and the least it can be dragged down to. */
  readonly minHeight?: number;
  /** The most it can be dragged up to; longer text scrolls inside the box. */
  readonly maxHeight?: number;
  /** Prose (descriptions, definitions) sets in the sans face; the default is the mono face. */
  readonly prose?: boolean;
  /**
   * The box takes the rest of its column instead of a set height, with no grip: long text
   * scrolls inside it, and the column's own Expand toggle is what gives it more room.
   */
  readonly fill?: boolean;
}

/**
 * A text box that grows by its grip: drag the bar underneath, or focus it and press the up and
 * down arrows. The height is held between `minHeight` and `maxHeight`, and the box never grows
 * on its own, so typing cannot push the page down.
 */
export const TextArea = ({
  minHeight = 96,
  maxHeight = 480,
  prose = false,
  fill = false,
  className,
  ...rest
}: TextAreaProps): ReactElement => {
  const [height, setHeight] = useState(minHeight);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const resizeTo = (next: number): void => setHeight(clamp(next, minHeight, maxHeight));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      resizeTo(height + gripKeyStep);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      resizeTo(height - gripKeyStep);
    }
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    drag.current = { startY: event.clientY, startHeight: height };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== null) {
      resizeTo(drag.current.startHeight + event.clientY - drag.current.startY);
    }
  };
  const onPointerUp = (): void => {
    drag.current = null;
  };

  const face = prose ? 'font-sans text-body leading-[1.6]' : 'font-mono text-ui leading-[1.65]';
  if (fill) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <textarea
          className={cx(
            fieldSurface,
            'min-h-24 w-full flex-1 resize-none border-0 px-3 py-2.5 outline-none placeholder:text-faint',
            face,
            className,
          )}
          {...rest}
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-col">
      <textarea
        style={{ height }}
        className={cx(
          fieldSurface,
          'w-full resize-none rounded-b-none border-0 px-3 py-2.5 outline-none',
          'placeholder:text-faint',
          face,
          className,
        )}
        {...rest}
      />
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize text box"
        aria-valuenow={height}
        aria-valuemin={minHeight}
        aria-valuemax={maxHeight}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="group grid h-2.5 cursor-ns-resize touch-none place-items-center rounded-b-control bg-bg ring-1 ring-line ring-inset"
      >
        <span className="h-[3px] w-8 rounded-chip bg-line-solid group-hover:bg-faint" />
      </div>
    </div>
  );
};
