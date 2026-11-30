import type { ComponentProps, KeyboardEvent, PointerEvent, ReactElement, ReactNode } from 'react';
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
  /**
   * Where the grip sits. `bottom` (the default) is the editors' grip under the box: drag down to
   * grow it. `top` is a composer's grip on the box's top edge: drag up to grow it.
   */
  readonly gripEdge?: 'top' | 'bottom';
  /**
   * Shown inside the box above the text, on the same surface (a composer's images waiting to be
   * sent). The box's height is the text's; this adds to it.
   */
  readonly above?: ReactNode;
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
  gripEdge = 'bottom',
  above,
  className,
  ...rest
}: TextAreaProps): ReactElement => {
  const [height, setHeight] = useState(minHeight);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const resizeTo = (next: number): void => setHeight(clamp(next, minHeight, maxHeight));
  // the grip sits on the edge that moves: a top grip grows the box as it goes up
  const growDirection = gripEdge === 'top' ? -1 : 1;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      resizeTo(height + growDirection * gripKeyStep);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      resizeTo(height - growDirection * gripKeyStep);
    }
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    drag.current = { startY: event.clientY, startHeight: height };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== null) {
      resizeTo(drag.current.startHeight + growDirection * (event.clientY - drag.current.startY));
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
            'min-h-24 w-full flex-1 resize-none border-0 px-3 py-2.5 outline-none placeholder:text-placeholder',
            face,
            className,
          )}
          {...rest}
        />
      </div>
    );
  }
  const top = gripEdge === 'top';
  const grip = (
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
      className={cx(
        'group grid h-2.5 cursor-ns-resize touch-none place-items-center bg-bg ring-1 ring-control-edge ring-inset',
        top ? 'rounded-t-control' : 'rounded-b-control',
      )}
    >
      <span className="h-[3px] w-8 rounded-chip bg-line-solid group-hover:bg-faint" />
    </div>
  );
  const edge = top ? 'rounded-t-none' : 'rounded-b-none';
  const text = (
    <textarea
      style={{ height }}
      className={cx(
        above === undefined ? cx(fieldSurface, edge) : 'bg-transparent',
        'w-full resize-none border-0 px-3 py-2.5 outline-none',
        'placeholder:text-placeholder',
        face,
        className,
      )}
      {...rest}
    />
  );
  return (
    <div className="flex min-h-0 flex-col">
      {top ? grip : null}
      {above === undefined ? (
        text
      ) : (
        <div className={cx(fieldSurface, edge, 'grid')}>
          {above}
          {text}
        </div>
      )}
      {top ? null : grip}
    </div>
  );
};
