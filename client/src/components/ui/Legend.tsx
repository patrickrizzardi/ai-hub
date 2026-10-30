import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

/** The colours a chart series takes: the palette's tokens, by name. */
export type SwatchTone = 'acc' | 'acc-deep' | 'acc-2' | 'faint' | 'dim' | 'ok' | 'warn' | 'crit';

const swatchClasses: Record<SwatchTone, string> = {
  acc: 'bg-acc',
  'acc-deep': 'bg-acc-deep',
  'acc-2': 'bg-acc-2',
  faint: 'bg-faint',
  dim: 'bg-dim',
  ok: 'bg-ok',
  warn: 'bg-warn',
  crit: 'bg-crit',
};

/** The fill class of a series' colour, so a chart's marks and its key can never disagree. */
export const swatchClass = (tone: SwatchTone): string => swatchClasses[tone];

export interface LegendItem {
  readonly label: string;
  readonly tone: SwatchTone;
  /** The series' figure, set in the mono face and pushed to the right: "12.8k", "$0.42". */
  readonly figure?: string;
}

/**
 * The key to a chart or a split bar: a swatch, a name and the figure for each part. `inline`
 * runs the items in one wrapping row under a chart; the default stacks them as a column, with
 * the figures lined up on the right.
 */
export const Legend = ({
  items,
  inline = false,
}: {
  readonly items: ReadonlyArray<LegendItem>;
  readonly inline?: boolean;
}): ReactElement => (
  <ul
    className={cx(
      'm-0 list-none p-0 text-label leading-none text-dim',
      inline ? 'flex flex-wrap gap-x-3.5 gap-y-1.5' : 'grid gap-2',
    )}
  >
    {items.map((item) => (
      <li key={item.label} className="flex justify-between gap-2">
        <span className="flex items-center">
          <i className={cx('mr-2 inline-block size-2 rounded-chip', swatchClasses[item.tone])} />
          {item.label}
        </span>
        {item.figure === undefined ? null : (
          <span className="font-mono text-fg">{item.figure}</span>
        )}
      </li>
    ))}
  </ul>
);
