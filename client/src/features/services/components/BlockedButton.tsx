import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import type { ButtonSize } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * A danger button that cannot be pressed for a reason the owner can act on: a disabled button takes
 * no focus or pointer, so a wrapper carries the tooltip and the name and state a focus stop needs.
 */
export const BlockedButton = ({
  name,
  reason,
  size = 'sm',
  align = 'end',
  className,
  children,
}: {
  readonly name: string;
  readonly reason: string;
  readonly size?: ButtonSize;
  /**
   * Which edge of the button the tip lines up with: `end` (a row's actions at the right, so the tip
   * opens leftward under the row) or `start` (a button at a dialog's left).
   */
  readonly align?: 'start' | 'end';
  /** Classes of the button inside the wrapper; the wrapper itself shares the row on a phone. */
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement => (
  // below the row, so it covers nothing above it (the boards)
  <Tooltip content={reason} side="bottom" align={align}>
    <span
      role="button"
      tabIndex={0}
      aria-disabled="true"
      aria-label={`${name}, unavailable`}
      aria-description={reason}
      className="inline-flex rounded-control max-sm:flex-1"
    >
      <Button
        variant="danger"
        size={size}
        disabled
        aria-hidden="true"
        tabIndex={-1}
        {...(className === undefined ? {} : { className })}
      >
        {children}
      </Button>
    </span>
  </Tooltip>
);
