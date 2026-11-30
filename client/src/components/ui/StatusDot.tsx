import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type DotStatus = 'ok' | 'warn' | 'idle' | 'crit' | 'wait' | 'held' | 'stopped';

interface StatusDotProps {
  readonly status: DotStatus;
  /** What the dot means, for screen readers and as its tooltip: "in a live session", "idle". */
  readonly label: string;
  /**
   * Pulses while something is happening. Defaults to on for `ok` (a live row) and off otherwise;
   * a waiting `warn` dot pulses when it needs you.
   */
  readonly pulse?: boolean;
  /** `sm` is a list row's 6px live dot; `md` the 7px dot in trees and turn headers. */
  readonly size?: 'sm' | 'md';
}

const tones: Record<DotStatus, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  idle: 'bg-idle',
  crit: 'bg-crit',
  wait: 'bg-wait',
  held: 'bg-held',
  stopped: 'bg-stopped',
};

/**
 * A small round status mark, one colour per meaning: green ok, amber needs you, red failed, grey idle,
 * blue waiting on an agent, orange paused, rose stopped.
 */
export const StatusDot = ({
  status,
  label,
  pulse = status === 'ok',
  size = 'sm',
}: StatusDotProps): ReactElement => (
  <span
    role="img"
    aria-label={label}
    title={label}
    className={cx(
      'inline-block flex-none rounded-round',
      size === 'sm' ? 'size-1.5' : 'size-[7px]',
      tones[status],
      pulse && 'animate-pulse-dot',
    )}
  />
);
