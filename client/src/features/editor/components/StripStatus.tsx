import type { ReactElement } from 'react';

import type { DotStatus } from '@/components/ui/StatusDot';
import { StatusDot } from '@/components/ui/StatusDot';
import { cx } from '@/lib/cx';

import type { RunState } from '../../org/running/sessionTrees';
import type { WorktreeRow } from '../logic/worktrees';

interface StatusLook {
  readonly dot: DotStatus;
  readonly words: string;
}

const looks: Record<RunState, StatusLook> = {
  run: { dot: 'ok', words: 'working' },
  need: { dot: 'warn', words: 'needs input' },
  wait: { dot: 'wait', words: 'waiting' },
  idle: { dot: 'idle', words: 'idle' },
  done: { dot: 'idle', words: 'completed' },
  fail: { dot: 'crit', words: 'failed' },
  stall: { dot: 'warn', words: 'stalled' },
  stop: { dot: 'stopped', words: 'stopped' },
};

/** The status words a worktree's strip shows: its agent's state, or yours. */
export const statusWords = (row: WorktreeRow): string => {
  if (row.mine) {
    return 'yours · no agent';
  }
  return row.state === null ? 'session gone' : looks[row.state].words;
};

/**
 * A worktree's status dot with its words: the agent's state, or a hollow ring for yours. The dot
 * pulses only for an agent working, and only while `pulse` holds (the live feed has dropped when it
 * does not: nothing says the agent is still at work).
 */
export const StripStatus = ({
  row,
  pulse,
  className,
}: {
  readonly row: WorktreeRow;
  readonly pulse: boolean;
  readonly className?: string;
}): ReactElement => {
  const words = statusWords(row);
  const look = row.state === null ? null : looks[row.state];
  return (
    <span
      className={cx('inline-flex items-center gap-1.5 text-small whitespace-nowrap', className)}
    >
      {row.mine || look === null ? (
        <span
          role="img"
          aria-label={row.mine ? 'yours' : 'its session is gone'}
          className="inline-block size-[7px] flex-none rounded-round border-[1.5px] border-dim"
        />
      ) : (
        <StatusDot
          status={look.dot}
          label={look.words}
          size="md"
          pulse={look.dot === 'ok' && pulse}
        />
      )}
      <span
        className={cx(row.state === 'need' || row.state === 'stall' ? 'text-warn' : 'text-dim')}
      >
        {words}
      </span>
    </span>
  );
};
