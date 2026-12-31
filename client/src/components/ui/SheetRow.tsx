import type { ComponentPropsWithRef, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

interface SheetRowProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  readonly icon: ReactNode;
  readonly label: string;
  readonly trailing?: ReactNode;
  readonly tone?: 'default' | 'warn' | 'crit';
}

const tones = {
  default: 'text-fg [&_svg]:text-dim',
  warn: 'text-warn',
  crit: 'text-crit',
} as const;

export const SheetRow = ({
  icon,
  label,
  trailing,
  tone = 'default',
  className,
  ...rest
}: SheetRowProps): ReactElement => (
  <button
    type="button"
    {...rest}
    className={cx(
      'flex min-h-12 w-full items-center gap-3 border-0 border-t border-line bg-transparent px-4 text-left text-ui hover:bg-hover disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
      tones[tone],
      className,
    )}
  >
    <span className="grid size-[18px] flex-none place-items-center">{icon}</span>
    {label}
    {trailing === undefined ? null : (
      <span className="ml-auto font-mono text-small text-dim">{trailing}</span>
    )}
  </button>
);
