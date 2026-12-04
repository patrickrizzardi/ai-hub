import type { CSSProperties, ReactElement, ReactNode, Ref } from 'react';

import { cx } from '@/lib/cx';

/*
 * The page layout every screen builds on: one continuous surface split by 1px hairlines (the
 * page's divider colour shows through a 1px gap). Frame regions (top bar, side lists, the right
 * column) are `rail`, a shade lighter than the `work` region in the middle.
 */

/**
 * The grid of regions. `columns` is its grid-template-columns, such as "260px 1fr 300px"; it is
 * a custom property, so a `className` breakpoint (`max-lg:grid-cols-1`) can still restack it.
 */
export const Regions = ({
  columns,
  children,
  className,
}: {
  readonly columns: string;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <div
    style={{ '--regions-columns': columns } as CSSProperties}
    className={cx(
      'grid h-full min-h-0 grid-cols-(--regions-columns) gap-px bg-line-solid',
      className,
    )}
  >
    {children}
  </div>
);

interface PanelProps {
  /** `rail` for a frame region (side list, right column), `work` for the work area. */
  readonly tone?: 'rail' | 'work';
  /** Names the region for screen readers. */
  readonly 'aria-label'?: string;
  readonly children: ReactNode;
  readonly className?: string;
  /** The region's element, for a page that moves focus into it. */
  readonly ref?: Ref<HTMLElement>;
}

/**
 * One region: fills its grid cell and lays its contents out in a column that never spills. It is
 * the containing block of anything absolutely positioned inside it (the `sr-only` labels of rows in
 * a scrolling list), so those are clipped to the region instead of stretching the page.
 */
export const Panel = ({
  tone = 'work',
  children,
  className,
  ref,
  ...rest
}: PanelProps): ReactElement => (
  <section
    ref={ref}
    aria-label={rest['aria-label']}
    className={cx(
      'relative flex min-h-0 min-w-0 flex-col overflow-hidden',
      tone === 'rail' ? 'bg-rail' : 'bg-region',
      className,
    )}
  >
    {children}
  </section>
);

interface PanelHeaderProps {
  /** Left of the title: a control that belongs to the whole region, such as a menu button. */
  readonly lead?: ReactNode;
  readonly title: ReactNode;
  /** The item's id, as ItemId's header form, right after a page-size title. */
  readonly titleId?: ReactNode;
  /** One dim line under the title. */
  readonly subtitle?: ReactNode;
  /** Right-aligned: a chip, a count, a button. */
  readonly action?: ReactNode;
  /** `section` is a side region's small dim heading; `page` a work area's 18px title. */
  readonly size?: 'section' | 'page';
}

/** A region's heading: title, an optional dim subtitle, and an action slot on the right. */
export const PanelHeader = ({
  lead,
  title,
  titleId,
  subtitle,
  action,
  size = 'section',
}: PanelHeaderProps): ReactElement => (
  <header className="flex flex-none items-center justify-between gap-2.5 px-4 pt-3.5 pb-2.5">
    <div className={cx('min-w-0', lead !== undefined && 'flex items-center gap-2.5')}>
      {lead}
      <div className="grid min-w-0 gap-1.5">
        {size === 'page' ? (
          // wraps: on a phone the id drops under the title instead of squeezing it to a few letters
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="m-0 max-w-full min-w-0 truncate text-title font-semibold tracking-[-0.015em]">
              {title}
            </h2>
            {titleId}
          </div>
        ) : (
          <h2 className="m-0 text-ui leading-[1.2] font-medium text-dim">{title}</h2>
        )}
        {subtitle === undefined ? null : (
          <p className="m-0 truncate text-ui leading-normal text-dim">{subtitle}</p>
        )}
      </div>
    </div>
    {action === undefined ? null : (
      <div className="flex flex-none items-center gap-2">{action}</div>
    )}
  </header>
);
