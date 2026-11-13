import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

/*
 * The panels a tab draws over its tables (docs/mockups/usage.html, `.panels` and `.pnl`): a row of
 * boxes on hairlines that wraps as the width falls, each with a heading (a tooltip when the heading
 * could be read two ways) and its own content; `PanelRow` is a label with a figure on the right.
 * The Efficiency, Waiting, Tools and Rules and picker tabs draw theirs with these.
 */

export const PanelGrid = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-px border-t border-line bg-line">
    {children}
  </div>
);

export const Panel = ({
  title,
  tip,
  wide = false,
  children,
}: {
  readonly title: string;
  readonly tip?: string;
  /** Two columns of the grid wide (a chart), one on a phone. */
  readonly wide?: boolean;
  readonly children: ReactNode;
}): ReactElement => {
  const heading = (
    <h3
      className="m-0 w-fit text-ui leading-[1.2] font-medium text-dim"
      {...(tip === undefined ? {} : { tabIndex: 0 })}
    >
      {title}
    </h3>
  );
  return (
    <section
      aria-label={title}
      className={cx(
        'grid min-w-0 content-start gap-2 bg-region px-[18px] pt-3 pb-3.5 max-[700px]:px-3.5',
        wide && 'col-span-2 max-[700px]:col-auto',
      )}
    >
      {tip === undefined ? heading : <Tooltip content={tip}>{heading}</Tooltip>}
      {children}
    </section>
  );
};

export const PanelRow = ({
  label,
  figure,
  swatch,
}: {
  readonly label: string;
  readonly figure: string;
  readonly swatch?: string;
}): ReactElement => (
  <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 border-b border-line py-1.5 text-label leading-normal">
    <span className="flex items-center overflow-hidden text-ellipsis whitespace-nowrap">
      {swatch === undefined ? null : (
        <i aria-hidden="true" className={cx('mr-1.5 inline-block size-2 flex-none', swatch)} />
      )}
      {label}
    </span>
    <span className="text-right font-mono text-dim tabular-nums">{figure}</span>
  </div>
);
