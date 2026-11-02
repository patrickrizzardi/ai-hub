import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

/** A run of a line's text, and whether it changed. */
export interface MarkedSegment {
  readonly text: string;
  readonly changed: boolean;
}

/*
 * The words that changed inside a line, brighter than the line's own tint: the removed side's on a
 * lighter red, the added side's on a lighter green (the -mark tokens). Each is a <mark>, the
 * element for text set off for its relevance, its browser yellow replaced by the tint. The line
 * around them says "Removed:" or "Added:" to a screen reader already, so the marks add no words of
 * their own.
 */
const tints = { removed: 'bg-crit-mark', added: 'bg-ok-mark' } as const;

export const WordMarks = ({
  segments,
  side,
}: {
  readonly segments: ReadonlyArray<MarkedSegment>;
  readonly side: 'removed' | 'added';
}): ReactElement => (
  <>
    {segments.map((segment, index) =>
      segment.changed ? (
        // the segments never reorder: they are a fixed reading of one line
        // eslint-disable-next-line react/no-array-index-key
        <mark key={index} className={cx('rounded-[2px] text-fg', tints[side])}>
          {segment.text}
        </mark>
      ) : (
        // eslint-disable-next-line react/no-array-index-key
        <span key={index}>{segment.text}</span>
      ),
    )}
  </>
);
