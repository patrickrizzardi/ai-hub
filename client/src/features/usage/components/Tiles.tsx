import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { TileChange } from '../logic/format';

/*
 * The row of tiles under a tab's heading (docs/mockups/usage.html, `.tiles`): a label,
 * a figure with a small unit, and its change on the range before, with an info tooltip on the
 * figure. Every tab draws its tiles with this one; the change's wording is `figureChange`'s
 * (points for a rate, percent for an amount), plain bold over faint, with no colour for better or
 * worse. Four across, or two by two on a phone.
 */

export interface TileModel {
  readonly name: string;
  readonly value: ReactNode;
  /** A small word after the figure ("of wall time", "agent-hours"). */
  readonly unit?: ReactNode;
  /** What the figure counts, for the tile whose label could be read two ways. */
  readonly tip?: string;
  readonly change: TileChange;
}

const Change = ({
  change,
  against,
}: {
  readonly change: TileChange;
  /** What the range before is called ("last week to Fri 15:00"); empty for all time. */
  readonly against: string;
}): ReactElement => (
  <span className="text-small leading-[1.3] text-faint">
    {change.kind === 'none' ? 'No earlier range to compare' : null}
    {change.kind === 'plain' ? change.text : null}
    {change.kind === 'empty' ? `None ${against}` : null}
    {change.kind === 'change' ? (
      <>
        <b className="font-mono font-medium text-dim">{change.text}</b> on {against}
      </>
    ) : null}
  </span>
);

const Big = ({
  children,
  tip,
}: {
  readonly children: ReactNode;
  readonly tip?: string;
}): ReactElement => {
  const figure = (
    <span
      {...(tip === undefined ? {} : { tabIndex: 0 })}
      className="w-fit text-[26px] leading-none font-semibold tracking-[-0.03em] tabular-nums max-[700px]:text-[22px]"
    >
      {children}
    </span>
  );
  return tip === undefined ? figure : <Tooltip content={tip}>{figure}</Tooltip>;
};

export const Small = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <small className="ml-1 text-ui font-medium tracking-normal text-dim">{children}</small>
);

/** The hairlines a tile draws by its place: a rule left of every tile but the first, and on a phone a rule above the second row. */
const edges = (index: number): string =>
  cx(
    index > 0 && 'border-l border-line',
    index > 0 && index % 2 === 0 && 'max-[700px]:border-l-0',
    index >= 2 && 'max-[700px]:border-t',
  );

const columnClass: Readonly<Record<number, string>> = {
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
};

export const Tiles = ({
  tiles,
  against,
}: {
  readonly tiles: ReadonlyArray<TileModel>;
  readonly against: string;
}): ReactElement => (
  <div
    className={cx(
      'grid border-b border-line max-[700px]:grid-cols-2',
      columnClass[tiles.length] ?? 'grid-cols-4',
    )}
  >
    {tiles.map((tile, index) => (
      <section
        key={tile.name}
        aria-label={tile.name}
        className={cx(
          'grid min-w-0 gap-1.5 px-[18px] pt-3 pb-3.5 max-[700px]:px-3.5 max-[700px]:pt-2.5 max-[700px]:pb-3',
          edges(index),
        )}
      >
        <span className="text-ui leading-[1.2] font-medium text-dim">{tile.name}</span>
        <Big {...(tile.tip === undefined ? {} : { tip: tile.tip })}>
          {tile.value}
          {tile.unit === undefined ? null : <Small>{tile.unit}</Small>}
        </Big>
        <Change change={tile.change} against={against} />
      </section>
    ))}
  </div>
);
