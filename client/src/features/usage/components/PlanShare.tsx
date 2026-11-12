import type { ReactElement } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { ShareSegment } from '../logic/shares';

/*
 * The Plans lens's "Share by agent" (docs/mockups/usage.html, `.stack` and `.legend`): a bar split
 * by agent, as wide as each one's share of the plan's tokens, and the key to its colours.
 */

const percent = (share: number): string => (share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`);

export const ShareBar = ({
  segments,
}: {
  readonly segments: ReadonlyArray<ShareSegment>;
}): ReactElement => {
  const words = segments.map((segment) => `${segment.label} ${percent(segment.share)}`).join(', ');
  return (
    <Tooltip content={`Share of tokens by agent: ${words}`}>
      <span
        role="img"
        tabIndex={0}
        aria-label={`Share by agent: ${words}`}
        className="flex h-2 w-[140px] gap-px overflow-hidden rounded-[1px] bg-surface-2"
      >
        {segments.map((segment) => (
          <i
            key={segment.label}
            className={cx('block h-full', segment.colour)}
            style={{ width: `${(segment.share * 100).toFixed(2)}%` }}
          />
        ))}
      </span>
    </Tooltip>
  );
};

/** The colour key over the Plans table (the phone's cards have no bar, so no key either). */
export const ShareLegend = ({
  entries,
}: {
  readonly entries: ReadonlyArray<{ readonly label: string; readonly colour: string }>;
}): ReactElement | null =>
  entries.length === 0 ? null : (
    <ul
      aria-label="Agent colours"
      className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 px-[18px] pt-2.5 pb-0 text-small text-dim"
    >
      {entries.map((entry) => (
        <li key={entry.label} className="inline-flex items-center gap-1.5">
          <i className={cx('h-2 w-2.5 rounded-[1px]', entry.colour)} />
          {entry.label}
        </li>
      ))}
    </ul>
  );
