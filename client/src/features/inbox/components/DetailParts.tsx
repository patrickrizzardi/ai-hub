import type { ReactElement, ReactNode } from 'react';

import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { longAge, shortAge } from '../logic/present';

/**
 * How long ago something happened, as "4m" (`short`, for a list row) or "4m ago". It reads the
 * shared one-second clock itself, so a page full of text does not render again every second.
 */
export const Ago = ({
  iso,
  short = false,
}: {
  readonly iso: string;
  readonly short?: boolean;
}): ReactElement => {
  const now = useNow();
  return <>{short ? shortAge(iso, now) : longAge(iso, now)}</>;
};

/** A titled part of a detail: a small dim heading with its content under it. */
export const Section = ({
  title,
  label,
  aside,
  children,
}: {
  readonly title: ReactNode;
  /** The region's name for screen readers, when the title alone does not say it. */
  readonly label?: string;
  /** Right-aligned beside the title: a count, a toggle. */
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <section aria-label={label} className="grid min-w-0 gap-2.5">
    <div className="flex min-h-7 items-center gap-3">
      <h2 className="m-0 text-ui leading-[1.2] font-medium text-dim">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

/** Words someone wrote to the owner (an agent's reason, the owner's note): set off by a left rule. */
export const Quote = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <blockquote
    className={cx(
      'm-0 max-w-[90ch] border-l-2 border-line-strong py-0.5 pl-3.5 text-body leading-[1.6] whitespace-pre-wrap text-prose',
      className,
    )}
  >
    {children}
  </blockquote>
);

type BannerTone = 'warn' | 'crit' | 'ok' | 'neutral';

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
  children,
}: {
  readonly tone: BannerTone;
  /** `alert` is a refusal the user must notice, announced at once; `note` is there from the start. */
  readonly role?: 'status' | 'alert' | 'note';
  readonly children: ReactNode;
}): ReactElement => {
  const look = banners[tone];
  return (
    <div
      role={role}
      className={cx(
        'flex items-start gap-2.5 rounded-control px-3.5 py-[11px] text-ui leading-normal text-fg ring-1 ring-inset [&_b]:font-semibold',
        look.box,
      )}
    >
      <Icon name={look.name} size={16} className={cx('mt-0.5', look.icon)} />
      <span>{children}</span>
    </div>
  );
};

/** A link or a button that goes to something else in the hub: cyan with a dotted underline. */
export const linkClass =
  'text-acc underline decoration-acc-dash underline-offset-[3px] hover:decoration-acc';
