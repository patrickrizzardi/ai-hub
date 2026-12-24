import type { ComponentPropsWithRef, ReactElement } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

interface HeaderCountButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  readonly icon: IconName;
  readonly label: string;
  readonly count: number | string;
  /** The count in `dim` instead of cyan: nothing to look at yet (PRs 0). */
  readonly quiet?: boolean;
  /** A cyan edge: some of what it counts is not yet opened. */
  readonly edged?: boolean;
}

/**
 * A button of the session header's row with an icon, a word and a count (Images, Artifacts). On a
 * phone it shows the icon and the count only. Other props (a popover trigger's) pass through to the button.
 */
export const HeaderCountButton = ({
  icon,
  label,
  count,
  quiet = false,
  edged = false,
  className,
  ...rest
}: HeaderCountButtonProps): ReactElement => (
  <button
    type="button"
    {...rest}
    className={cx(
      'inline-flex items-center gap-1.5 rounded-control border-0 bg-surface-2 px-2.5 py-[7px] text-label leading-none font-medium whitespace-nowrap text-fg ring-1 ring-inset hover:bg-hover max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center',
      edged ? 'ring-acc-edge' : 'ring-line',
      className,
    )}
  >
    <Icon name={icon} size={16} />
    <span className="max-sm:hidden">{label}</span>
    <span className={cx('font-mono', quiet ? 'text-dim' : 'text-acc')}>{count}</span>
  </button>
);
