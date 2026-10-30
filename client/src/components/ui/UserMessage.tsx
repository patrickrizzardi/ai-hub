import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Markdown } from './Markdown';

/** The bubble shared by a sent message and a queued one: cyan-tinted, 3px corners. */
export const bubbleLook = 'rounded-control px-3.5 py-2.5 ring-1 ring-inset';

interface UserMessageProps {
  /** What you wrote, as markdown. */
  readonly source: string;
  /** The label over the bubble; "You" unless a queued message says otherwise. */
  readonly who?: string;
  /** Takes the whole width of its column, as in the narrow agent pane, instead of 80%. */
  readonly fill?: boolean;
  /** The turn it started failed before the agent saw it: amber outline instead of the cyan tint. */
  readonly undelivered?: boolean;
}

/**
 * Your message: right-aligned in a cyan-tinted bubble under "You". Place it in a grid column, the
 * way the transcript lays out its messages.
 */
export const UserMessage = ({
  source,
  who = 'You',
  fill = false,
  undelivered = false,
}: UserMessageProps): ReactElement => (
  <div className={cx('grid gap-1 justify-self-end', fill ? 'w-full' : 'max-w-[80%]')}>
    <span className="text-right text-small leading-none font-medium text-dim">{who}</span>
    <div
      className={cx(
        bubbleLook,
        undelivered ? 'bg-warn-wash ring-warn-hair' : 'bg-acc-tint ring-acc-hair',
      )}
    >
      <Markdown source={source} size="bubble" />
    </div>
  </div>
);
