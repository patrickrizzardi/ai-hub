import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

export interface Segment<Value extends string> {
  readonly value: Value;
  readonly label: ReactNode;
  /**
   * A card's name, the line above its `label`: the chosen card draws a check mark after it, so the
   * choice reads without its colour (the scope and account cards).
   */
  readonly title?: ReactNode;
  /** What the choice means, for one that could be read two ways (such as "Keep"). */
  readonly tip?: string;
  /**
   * Shown but not choosable (a service switched off): dimmed, skipped by the arrow keys, and never
   * chosen. Say why beside the group, since a disabled button shows no tooltip.
   */
  readonly disabled?: boolean;
}

interface SegmentedControlProps<Value extends string> {
  readonly segments: ReadonlyArray<Segment<Value>>;
  readonly value: Value;
  readonly onValueChange: (value: Value) => void;
  /** Names the group for screen readers, since the label above it is not a `<label>`. */
  readonly 'aria-label': string;
  /** A choice waiting to be saved: it gets a cyan underline on top of the raised fill. */
  readonly staged?: boolean;
  /**
   * `segments` is the compact row; `cards` lays each choice out as a tile that fills a grid
   * column, for choices that carry a name, a description and chips (the agents on the start
   * panel). `rows` stacks the choices full width, one line each, name on the left and a dim note
   * on the right (the hand-over dialog's receivers). Same radio group in every look: the arrow
   * keys move the choice and Tab leaves it.
   */
  readonly look?: 'segments' | 'cards' | 'rows';
  /**
   * The compact row sits in its own dark well with a hairline ring, so it reads as a switch
   * between two views (the Inbox diff's Side by side and Inline) rather than a row of filters.
   */
  readonly framed?: boolean;
  /**
   * A switch that is the main control of an editor: roomier segments, and on a phone the group
   * fills the row with segments at least 44px tall.
   */
  readonly wide?: boolean;
  readonly className?: string;
  /**
   * `automatic` (the default) is the usual radio group: an arrow key moves the choice and focus
   * together. `manual` is for a choice that is saved the moment it changes: the arrow keys move
   * focus between the options and only Enter, Space or a click chooses, so walking past an option
   * does not save it.
   */
  readonly activation?: 'automatic' | 'manual';
  /**
   * A save is on its way: the segments read as unavailable (aria-disabled, 50%) and ignore
   * choices, yet keep focus, since a disabled button would drop it.
   */
  readonly busy?: boolean;
  /**
   * `all` (the default): the four arrow keys move the choice. `horizontal`: only left and right do,
   * so up and down reach a surface around the group, such as the rows of a menu it heads.
   */
  readonly arrows?: 'all' | 'horizontal';
}

/** A card's name, with the check mark the chosen card draws after it. */
export const CardTitle = ({
  title,
  on,
}: {
  readonly title: ReactNode;
  readonly on: boolean;
}): ReactElement => (
  <span className="flex flex-wrap items-center gap-1.5 text-row leading-[1.3] font-medium">
    {title}
    {on ? <Icon name="check" size={13} strokeWidth={2.4} className="text-acc" /> : null}
  </span>
);

/**
 * Pick one of a few: a row of segments where the chosen one has the raised fill. A radio group, so
 * the arrow keys move the choice and Tab leaves the group.
 */
export const SegmentedControl = <Value extends string>({
  segments,
  value,
  onValueChange,
  staged = false,
  look = 'segments',
  framed = false,
  wide = false,
  className,
  activation = 'automatic',
  busy = false,
  arrows = 'all',
  ...rest
}: SegmentedControlProps<Value>): ReactElement => {
  const cards = look === 'cards';
  const tiles = look !== 'segments';
  // nothing chosen yet (the start panel's agents): the first tile stays reachable by Tab
  const anyOn = segments.some((segment) => segment.value === value);
  const firstOpen = segments.findIndex((segment) => segment.disabled !== true);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const manual = activation === 'manual';
  // manual activation: the option holding focus, which can differ from the chosen one; null while
  // focus is outside the group, so Tab lands on the chosen option again
  const [focused, setFocused] = useState<number | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    if (arrows === 'all') {
      steps['ArrowDown'] = 1;
      steps['ArrowUp'] = -1;
    }
    const step = steps[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    if (busy) {
      return;
    }
    const chosen = segments.findIndex((segment) => segment.value === value);
    const index = manual ? (focused ?? chosen) : chosen;
    // from nothing chosen, forward lands on the first and backward on the last
    let next = (index + step + segments.length) % segments.length;
    if (index < 0) {
      next = step > 0 ? 0 : segments.length - 1;
    }
    // a disabled choice is passed over
    for (let tries = 1; tries < segments.length && segments[next]?.disabled === true; tries += 1) {
      next = (next + step + segments.length) % segments.length;
    }
    const segment = segments[next]?.disabled === true ? undefined : segments[next];
    if (segment !== undefined) {
      if (manual) {
        setFocused(next);
      } else {
        onValueChange(segment.value);
      }
      refs.current[next]?.focus();
    }
  };
  return (
    <div
      role="radiogroup"
      aria-label={rest['aria-label']}
      onKeyDown={onKeyDown}
      onBlur={
        manual
          ? (event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setFocused(null);
              }
            }
          : undefined
      }
      className={cx(
        {
          segments: cx(
            'inline-flex w-fit flex-wrap gap-0.5',
            framed && 'rounded-control bg-bg p-[3px] ring-1 ring-line ring-inset',
            wide && 'max-sm:w-full!',
          ),
          cards: 'grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2',
          rows: 'grid gap-1.5',
        }[look],
        busy && 'opacity-50',
        className,
      )}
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
            aria-disabled={busy || undefined}
            disabled={segment.disabled}
            tabIndex={
              (
                manual && focused !== null
                  ? focused === index
                  : on || (!anyOn && index === firstOpen)
              )
                ? 0
                : -1
            }
            onFocus={manual ? (): void => setFocused(index) : undefined}
            onClick={() => {
              if (!busy) {
                onValueChange(segment.value);
              }
            }}
            className={cx(
              framed && !tiles ? 'rounded-[1px]' : 'rounded-control',
              'border-0 disabled:cursor-not-allowed disabled:opacity-40',
              tiles
                ? cx(
                    'text-left ring-1 ring-inset',
                    cards
                      ? 'grid content-start justify-items-start gap-1 p-2.5'
                      : 'flex items-baseline gap-2 px-2.5 py-[9px]',
                    on ? 'bg-acc-soft ring-acc' : 'bg-surface ring-line hover:bg-hover',
                  )
                : cx(
                    'py-1.5 text-label leading-none font-medium whitespace-nowrap',
                    wide ? 'px-3.5 max-sm:min-h-11 max-sm:flex-1 max-sm:px-0' : 'px-2.5',
                    on
                      ? 'bg-hover text-fg'
                      : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
                    on && staged && 'shadow-[inset_0_-2px_0_var(--color-acc)]',
                  ),
            )}
          >
            {segment.title === undefined ? null : <CardTitle title={segment.title} on={on} />}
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
