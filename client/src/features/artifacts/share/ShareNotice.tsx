import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

type Tone = 'ok' | 'crit' | 'warn';

const looks: Record<
  Tone,
  { readonly box: string; readonly lead: string; readonly icon: 'check' | 'warn' }
> = {
  ok: { box: 'bg-ok-soft ring-ok-edge', lead: 'text-ok', icon: 'check' },
  crit: { box: 'bg-crit-wash ring-crit-edge', lead: 'text-crit', icon: 'warn' },
  warn: { box: 'bg-warn-wash ring-warn-hair', lead: 'text-warn', icon: 'warn' },
};

export const ShareNotice = ({
  tone,
  lead,
  role = 'status',
  children,
}: {
  readonly tone: Tone;
  readonly lead: string;
  readonly role?: 'status' | 'alert';
  readonly children?: ReactNode;
}): ReactElement => (
  <div
    role={role}
    className={cx(
      'flex items-start gap-2 rounded-control px-2.5 py-2 text-label leading-normal text-fg ring-1 ring-inset',
      looks[tone].box,
    )}
  >
    <Icon name={looks[tone].icon} size={14} className={cx('mt-0.5 flex-none', looks[tone].lead)} />
    <span>
      <span className={cx('font-semibold', looks[tone].lead)}>{lead}</span> {children}
    </span>
  </div>
);
