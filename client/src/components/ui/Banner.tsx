import type { ReactElement, ReactNode } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

export type BannerTone = 'warn' | 'crit' | 'ok' | 'neutral';

const banners: Record<BannerTone, { box: string; icon: string; name: IconName }> = {
  warn: { box: 'bg-warn-wash ring-warn-hair', icon: 'text-warn', name: 'warn' },
  crit: { box: 'bg-crit-soft ring-crit-edge', icon: 'text-crit', name: 'warn' },
  ok: { box: 'bg-ok-soft ring-ok-edge', icon: 'text-ok', name: 'check' },
  neutral: { box: 'bg-surface-2 ring-line', icon: 'text-dim', name: 'send' },
};

/**
 * A boxed message above a detail: a heads-up (`warn`), a danger to weigh before a delete (`crit`), a
 * confirmation (`ok`) or a note that something was sent (`neutral`). The bold lead-in goes in <b>.
 */
export const Banner = ({
  tone,
  role = 'status',
  icon,
  compact = false,
  actions,
  children,
}: {
  readonly tone: BannerTone;
  /**
   * `alert` is a refusal the user must notice, announced at once; `note` is there from the start;
   * `none` is a banner placed inside a live region its page keeps mounted, which announces it.
   */
  readonly role?: 'status' | 'alert' | 'note' | 'none';
  /** Replaces the tone's icon, for a banner whose lead is live, such as the `Spinner` of a run in progress. */
  readonly icon?: ReactNode;
  /** The 8px-padded 12.5px version for a side column, such as the org chart's inspector. */
  readonly compact?: boolean;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}): ReactElement => {
  const look = banners[tone];
  return (
    <div
      role={role}
      className={cx(
        'flex items-start rounded-control leading-normal text-fg ring-1 ring-inset [&_b]:font-semibold',
        compact ? 'gap-2 px-2.5 py-2 text-label' : 'gap-2.5 px-3.5 py-[11px] text-ui',
        look.box,
      )}
    >
      {icon === undefined ? (
        <Icon
          name={look.name}
          size={compact ? 14 : 16}
          className={cx('mt-0.5 flex-none', look.icon)}
        />
      ) : (
        icon
      )}
      {actions === undefined ? (
        <span>{children}</span>
      ) : (
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span>{children}</span>
          <div className="-mr-1 flex justify-end gap-0.5">{actions}</div>
        </div>
      )}
    </div>
  );
};
