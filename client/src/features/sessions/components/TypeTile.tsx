import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { stampOf } from '../logic/fileTypes';

/**
 * The dog-eared type tile: a page with a folded corner and the file's extension stamped at its
 * foot, where an image's thumbnail would be. Neutral grey for every type (cyan is kept for what is
 * live or clickable). `chip` is the 44 px tile of a pending chip, `row` the 34 × 40 one in a sent
 * file's row; `dim` is a refused file's. The name is announced by the chip or row it sits in.
 */
export const TypeTile = ({
  name,
  size,
  dim = false,
  className,
}: {
  readonly name: string;
  readonly size: 'chip' | 'row';
  readonly dim?: boolean;
  readonly className?: string;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'relative grid flex-none content-end justify-items-center rounded-chip bg-surface-3',
      '[clip-path:polygon(0_0,calc(100%_-_11px)_0,100%_11px,100%_100%,0_100%)]',
      "after:absolute after:top-0 after:right-0 after:size-[11px] after:rounded-bl-[2px] after:bg-tile-fold after:content-['']",
      size === 'chip' ? 'size-11' : 'h-10 w-[34px]',
      dim ? 'text-dim' : 'text-prose',
      className,
    )}
  >
    <span
      className={cx(
        'absolute top-2 grid gap-[3px]',
        size === 'chip' ? 'right-3.5 left-2' : 'right-3 left-[7px]',
      )}
    >
      <i className="block h-0.5 rounded-[1px] bg-tile-line" />
      <i className="mr-[5px] block h-0.5 rounded-[1px] bg-tile-line" />
      <i className="block h-0.5 rounded-[1px] bg-tile-line" />
    </span>
    <b
      className={cx(
        'font-mono font-semibold tracking-[0.02em]',
        size === 'chip' ? 'pb-[7px] text-[10px] leading-none' : 'pb-1.5 text-[9.5px] leading-none',
      )}
    >
      {stampOf(name)}
    </b>
  </span>
);
