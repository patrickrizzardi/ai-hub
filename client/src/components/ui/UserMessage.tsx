import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Markdown } from './Markdown';
import { Tooltip } from './Tooltip';

/** The bubble shared by a sent message and a queued one: cyan-tinted, 3px corners. */
export const bubbleLook = 'rounded-control px-3.5 py-2.5 ring-1 ring-inset';

/**
 * The width of a bubble that carries images: the set's 420 px and the bubble's 14 px padding on
 * each side. The image set measures itself against its column (a size container, which has no
 * width of its own), so a bubble sized by its words collapsed to them: an images-only message was an
 * empty box, and a short one a sliver of a thumbnail.
 */
export const imageBubbleWidth = 'w-[448px]';

interface UserMessageProps {
  /** What you wrote, as markdown. */
  readonly source: string;
  /** The label over the bubble; "You" unless a queued message says otherwise. */
  readonly who?: string;
  /** One sentence on who that label is and why they sent it; shown on hover and focus. */
  readonly whoTip?: string;
  /** Takes the whole width of its column, as in the narrow agent pane, instead of 80%. */
  readonly fill?: boolean;
  /** The turn it started failed before the agent saw it: amber outline instead of the cyan tint. */
  readonly undelivered?: boolean;
  /** Shown in the bubble above the words: the images the message carries. */
  readonly attachments?: ReactNode;
}

/**
 * Your message: right-aligned in a cyan-tinted bubble under "You". Place it in a grid column, the
 * way the transcript lays out its messages.
 */
export const UserMessage = ({
  source,
  who = 'You',
  whoTip,
  fill = false,
  undelivered = false,
  attachments,
}: UserMessageProps): ReactElement => {
  const label = (
    <span
      tabIndex={whoTip === undefined ? undefined : 0}
      className="justify-self-end text-right text-small leading-none font-medium text-dim"
    >
      {who}
    </span>
  );
  return (
    <div
      className={cx(
        'grid gap-1 justify-self-end',
        fill ? 'w-full' : 'max-w-[80%] max-sm:max-w-[88%]',
        attachments !== undefined && !fill && imageBubbleWidth,
      )}
    >
      {whoTip === undefined ? label : <Tooltip content={whoTip}>{label}</Tooltip>}
      <div
        className={cx(
          bubbleLook,
          'grid min-w-0 gap-2.5',
          undelivered ? 'bg-warn-wash ring-warn-hair' : 'bg-acc-tint ring-acc-hair',
        )}
      >
        {attachments}
        {/* a message of images alone has no words */}
        {source.trim() === '' && attachments !== undefined ? null : (
          <Markdown source={source} size="bubble" />
        )}
      </div>
    </div>
  );
};
