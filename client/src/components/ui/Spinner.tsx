import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

interface SpinnerProps {
  /** Pixel size. */
  readonly size?: number;
  /** What is loading, for screen readers. */
  readonly label?: string;
  readonly className?: string;
}

/** A quarter arc turning in cyan: something is happening and will finish on its own. */
export const Spinner = ({
  size = 18,
  label = 'Loading',
  className,
}: SpinnerProps): ReactElement => (
  <svg
    role="status"
    aria-label={label}
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    strokeWidth={2.5}
    className={cx('flex-none animate-spinner', className)}
  >
    <circle cx="12" cy="12" r="9" className="stroke-line-solid" />
    <path d="M12 3a9 9 0 0 1 9 9" className="stroke-acc" strokeLinecap="round" />
  </svg>
);
