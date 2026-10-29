import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useRef } from 'react';

import { cx } from '@/lib/cx';

import { Tooltip } from './Tooltip';

export interface Segment<Value extends string> {
  readonly value: Value;
  readonly label: ReactNode;
  /** What the choice means, for one that could be read two ways (such as "Keep"). */
  readonly tip?: string;
}

interface SegmentedControlProps<Value extends string> {
  readonly segments: ReadonlyArray<Segment<Value>>;
  readonly value: Value;
  readonly onValueChange: (value: Value) => void;
  /** Names the group for screen readers, since the label above it is not a `<label>`. */
  readonly 'aria-label': string;
  /** A choice waiting to be saved: it gets a cyan underline on top of the raised fill. */
  readonly staged?: boolean;
  readonly className?: string;
}

/**
 * Pick one of a few: a row of segments where the chosen one has the raised fill. A radio group, so
 * the arrow keys move the choice and Tab leaves the group.
 */
export const SegmentedControl = <Value extends string>({
  segments,
  value,
  onValueChange,
  staged = false,
  className,
  ...rest
}: SegmentedControlProps<Value>): ReactElement => {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    const index = segments.findIndex((segment) => segment.value === value);
    const next = (index + step + segments.length) % segments.length;
    const segment = segments[next];
    if (segment !== undefined) {
      onValueChange(segment.value);
      refs.current[next]?.focus();
    }
  };
  return (
    <div
      role="radiogroup"
      aria-label={rest['aria-label']}
      onKeyDown={onKeyDown}
      className={cx('inline-flex w-fit flex-wrap gap-0.5', className)}
    >
      {segments.map((segment, index) => {
        const on = segment.value === value;
        const button = (
          <button
            key={segment.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onValueChange(segment.value)}
            className={cx(
              'rounded-control border-0 px-2.5 py-1.5 text-label leading-none font-medium whitespace-nowrap',
              on ? 'bg-hover text-fg' : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
              on && staged && 'shadow-[inset_0_-2px_0_var(--color-acc)]',
            )}
          >
            {segment.label}
          </button>
        );
        return segment.tip === undefined ? (
          button
        ) : (
          <Tooltip key={segment.value} content={segment.tip}>
            {button}
          </Tooltip>
        );
      })}
    </div>
  );
};
