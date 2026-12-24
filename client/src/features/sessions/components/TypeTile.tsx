import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { stampOf } from '../logic/fileTypes';

const tileSize = { chip: 'size-11', row: 'h-10 w-[34px]', cell: 'h-[66px] w-14' } as const;
const lineLook = {
  chip: 'top-2 right-3.5 left-2 gap-[3px]',
  row: 'top-2 right-3 left-[7px] gap-[3px]',
  cell: 'top-3 right-[18px] left-2.5 gap-1',
} as const;
const stampLook = {
  chip: 'pb-[7px] text-[10px]',
  row: 'pb-1.5 text-[9.5px]',
  cell: 'pb-[9px] text-micro',
} as const;

export const TypeTile = ({
  name,
  size,
  dim = false,
  className,
}: {
  readonly name: string;
  readonly size: 'chip' | 'row' | 'cell';
  readonly dim?: boolean;
  readonly className?: string;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'relative grid flex-none content-end justify-items-center rounded-chip bg-surface-3',
      size === 'cell'
        ? '[clip-path:polygon(0_0,calc(100%_-_14px)_0,100%_14px,100%_100%,0_100%)] after:size-3.5'
        : '[clip-path:polygon(0_0,calc(100%_-_11px)_0,100%_11px,100%_100%,0_100%)] after:size-[11px]',
      "after:absolute after:top-0 after:right-0 after:rounded-bl-[2px] after:bg-tile-fold after:content-['']",
      tileSize[size],
      dim ? 'text-dim' : 'text-prose',
      className,
    )}
  >
    <span className={cx('absolute grid', lineLook[size])}>
      <i className="block h-0.5 rounded-[1px] bg-tile-line" />
      <i className="mr-[5px] block h-0.5 rounded-[1px] bg-tile-line" />
      <i className="block h-0.5 rounded-[1px] bg-tile-line" />
    </span>
    <b className={cx('font-mono leading-none font-semibold tracking-[0.02em]', stampLook[size])}>
      {stampOf(name)}
    </b>
  </span>
);
