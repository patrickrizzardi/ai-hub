import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

const sizes = {
  // the top bar's mark
  md: { ring: 'size-[18px]', dot: 'size-1.5' },
  // the sign-in card's mark
  lg: { ring: 'size-6', dot: 'size-2' },
} as const;

/** The hub's mark: a cyan ring around a dot. */
export const LogoMark = ({ size = 'md' }: { readonly size?: keyof typeof sizes }): ReactElement => (
  <span role="img" aria-label="Hub" className="flex items-center">
    <span
      className={cx(
        'grid flex-none place-items-center rounded-round border-2 border-acc',
        sizes[size].ring,
      )}
    >
      <span className={cx('rounded-round bg-acc', sizes[size].dot)} />
    </span>
  </span>
);
