import type { TaskStatus } from '@shared/validation/Board';
import type { CSSProperties, ReactElement, ReactNode } from 'react';

import { initialsOf } from '@/components/ui/Avatar';
import { cx } from '@/lib/cx';

import { cardNumber, statusLabels } from '../logic/model';

/* The small pieces the board's cards, columns and panel share. */

const statusColour: Readonly<Record<TaskStatus, string>> = {
  backlog: 'var(--color-st-backlog)',
  queued: 'var(--color-st-queued)',
  inProgress: 'var(--color-st-in-progress)',
  needsReview: 'var(--color-st-needs-review)',
  inReview: 'var(--color-st-in-review)',
  blocked: 'var(--color-st-blocked)',
  parked: 'var(--color-st-parked)',
  done: 'var(--color-st-done)',
  cancelled: 'var(--color-st-cancelled)',
};

/** Sets `--c` to a status's colour; the dot, pill and heading under it read it. */
export const statusStyle = (status: TaskStatus): CSSProperties =>
  ({ '--c': statusColour[status] }) as CSSProperties;

export const StatusDot = ({ status }: { readonly status: TaskStatus }): ReactElement => (
  <span
    aria-hidden="true"
    style={statusStyle(status)}
    className="size-[7px] flex-none rounded-round bg-(--c)"
  />
);

/** The status as a tinted chip with its dot; In progress pulses. */
export const StatusPill = ({ status }: { readonly status: TaskStatus }): ReactElement => (
  <span
    style={statusStyle(status)}
    className="inline-flex items-center gap-[5px] rounded-chip bg-[color-mix(in_srgb,var(--c)_13%,transparent)] py-1 pr-[7px] pl-1.5 text-micro leading-none font-medium whitespace-nowrap text-(--c)"
  >
    <span
      aria-hidden="true"
      className={cx(
        'size-1.5 rounded-round bg-(--c)',
        status === 'inProgress' && 'animate-pulse-dot',
      )}
    />
    {statusLabels[status]}
  </span>
);

export const CardId = ({ id }: { readonly id: number }): ReactElement => (
  <span className="font-mono text-micro leading-none font-medium text-faint">{cardNumber(id)}</span>
);

/** An agent as a round mark with its initials and its name; Patrick's mark is amber. */
export const AgentMark = ({
  name,
  patrick = false,
  hideName = false,
}: {
  readonly name: string | null;
  readonly patrick?: boolean;
  readonly hideName?: boolean;
}): ReactElement => {
  if (name === null) {
    return <span className="text-small text-faint">Unassigned</span>;
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-small whitespace-nowrap text-dim">
      <span
        aria-hidden="true"
        className={cx(
          'inline-grid size-5 flex-none place-items-center rounded-round font-mono text-[8.5px] leading-none font-semibold ring-1 ring-inset',
          patrick ? 'bg-warn-soft text-warn ring-warn-hair' : 'bg-hover text-dim ring-line-strong',
        )}
      >
        {initialsOf(name)}
      </span>
      {hideName ? null : <span className="overflow-hidden text-ellipsis">{name}</span>}
    </span>
  );
};

/** The small caps label over a section of the panel. */
export const SectionLabel = ({
  children,
  aside,
}: {
  readonly children: ReactNode;
  readonly aside?: ReactNode;
}): ReactElement => (
  <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] leading-none font-medium tracking-[0.09em] text-faint uppercase">
    <span>{children}</span>
    {aside === undefined ? null : aside}
  </div>
);

/** A one-line aside under a control. */
export const Hint = ({
  children,
  tone = 'faint',
}: {
  readonly children: ReactNode;
  readonly tone?: 'faint' | 'crit';
}): ReactElement => (
  <span className={cx('text-meta leading-[1.4]', tone === 'crit' ? 'text-crit' : 'text-faint')}>
    {children}
  </span>
);
