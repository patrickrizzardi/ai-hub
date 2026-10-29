import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

interface EmptyStateProps {
  readonly title: string;
  /** One or two sentences: why it is empty and what to do about it. */
  readonly description?: string;
  /** An icon above the title. */
  readonly icon?: ReactNode;
  /** The one action that fills the page, usually a Button. */
  readonly action?: ReactNode;
  readonly className?: string;
}

/** What a list or page shows when there is nothing in it yet. */
export const EmptyState = ({
  title,
  description,
  icon,
  action,
  className,
}: EmptyStateProps): ReactElement => (
  <div
    className={cx(
      'flex flex-col items-center justify-center gap-3 px-6 py-12 text-center',
      className,
    )}
  >
    {icon === undefined ? null : <div className="text-faint">{icon}</div>}
    <h2 className="m-0 text-body leading-[1.3] font-medium text-fg">{title}</h2>
    {description === undefined ? null : (
      <p className="m-0 max-w-[44ch] text-ui leading-normal text-dim">{description}</p>
    )}
    {action === undefined ? null : <div className="mt-1">{action}</div>}
  </div>
);
