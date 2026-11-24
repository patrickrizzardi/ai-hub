import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

interface SpinnerProps {
  /** Pixel size. */
  readonly size?: number;
  /** What is loading, for screen readers. */
  readonly label?: string;
  /** Cyan for something live; amber where the surface around it is amber (the Pause all bar). */
  readonly tone?: 'acc' | 'warn';
  readonly className?: string;
}

/** A quarter arc turning in cyan: something is happening and will finish on its own. */
export const Spinner = ({
  size = 18,
  label = 'Loading',
  tone = 'acc',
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
    <circle
      cx="12"
      cy="12"
      r="9"
      className={tone === 'warn' ? 'stroke-[rgb(245_165_36/0.25)]' : 'stroke-line-solid'}
    />
    <path
      d="M12 3a9 9 0 0 1 9 9"
      className={tone === 'warn' ? 'stroke-warn' : 'stroke-acc'}
      strokeLinecap="round"
    />
  </svg>
);
