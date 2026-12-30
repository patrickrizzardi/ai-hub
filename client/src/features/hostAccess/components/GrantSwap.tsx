import type { ReactElement } from 'react';

import type { SshUntil } from '@shared/validation/SshAccess';

import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

import type { AccessSwap, Direction, Holding, Returns } from '../logic/accessRequest';
import { directionText } from '../logic/accessRequest';
import { endsLabel, timeLeftLabel } from '../logic/grantClock';
import { waitsTarget } from '../logic/until';
import { EditTimer } from './EditTimer';

/** More access than now is the one direction that spends amber; the word carries it, never colour alone. */
export const DirectionMark = ({ direction }: { readonly direction: Direction }): ReactElement => (
  <span
    className={cx(
      'rounded-chip border px-[5px] py-[3px] font-mono text-micro leading-none font-medium whitespace-nowrap',
      direction === 'more'
        ? 'border-warn-hair bg-warn-soft text-warn'
        : 'border-line-strong text-prose',
    )}
  >
    {directionText(direction)}
  </span>
);

/** What the agent holds, as a line of the swap. */
const HoldingLine = ({
  holding,
  now,
}: {
  readonly holding: Holding;
  readonly now: number;
}): ReactElement => {
  if (holding.kind === 'none') {
    return <span className="font-mono text-meta text-dim">No access</span>;
  }
  const level = holding.level === null ? '' : `${holding.level} · `;
  if (holding.kind === 'noLimit') {
    return <span className="font-mono text-meta text-dim">{level}Standing · no limit</span>;
  }
  if (holding.kind === 'unknown') {
    return <span className="font-mono text-meta text-dim">{level}How long: unknown</span>;
  }
  if (holding.kind === 'waits') {
    return (
      <span className="font-mono text-meta leading-[1.4] text-dim">
        {level}
        <b className="font-medium text-fg">Until {waitsTarget(holding.until)} is done</b>
      </span>
    );
  }
  return (
    <span className="font-mono text-meta leading-[1.4] text-dim">
      {level}
      <b className="font-medium text-fg">{timeLeftLabel(holding.msLeft)}</b> · ends{' '}
      {endsLabel(holding.endsAt, now)}
    </span>
  );
};

/** How the access underneath ends, for the "then returns to" line. */
const baseEnd = (holding: Extract<Returns, { kind: 'base' }>['holding'], now: number): string => {
  if (holding.kind === 'noLimit') {
    return 'no limit';
  }
  if (holding.kind === 'waits') {
    return `until ${waitsTarget(holding.until)} is done`;
  }
  return holding.kind === 'unknown' ? 'length unknown' : `ends ${endsLabel(holding.endsAt, now)}`;
};

/** "then returns to …": what the agent holds again when the temporary access ends. */
export const ReturnsLine = ({
  returns,
  now,
}: {
  readonly returns: Returns;
  readonly now: number;
}): ReactElement | null => {
  if (returns.kind === 'none') {
    return null;
  }
  if (returns.kind === 'baseEndsFirst') {
    return (
      <span className="border-t border-dashed border-line-strong pt-[5px] text-small leading-[1.4] text-prose">
        then <b className="font-medium text-warn">no access</b>: its base access ends{' '}
        {endsLabel(returns.endsAt, now)}, first
      </span>
    );
  }
  return (
    <span className="border-t border-dashed border-line-strong pt-[5px] text-small leading-[1.4] text-prose">
      then returns to <b className="font-medium text-fg">its base access</b> (
      {baseEnd(returns.holding, now)})
    </span>
  );
};

/** One tick per hour of the requested grant, all of it still ahead; the longest grants share ticks. */
const RequestedTicks = ({ hours }: { readonly hours: number }): ReactElement => {
  const count = clamp(hours, 1, 24);
  return (
    <div
      aria-hidden="true"
      className="grid h-2 w-[120px] gap-0.5"
      style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }}
    >
      {Array.from({ length: count }, (_, index) => (
        <i key={index} className="rounded-[1px] bg-acc" />
      ))}
    </div>
  );
};

/** The timer text of the "If you approve" half with the owner's "Edit" beside it. */
const TimerLine = ({
  action,
  children,
}: {
  readonly action: ReactElement | null;
  readonly children: ReactElement;
}): ReactElement => (
  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
    {children}
    {action}
  </div>
);

/** What approving makes: a clock of hours with its ticks, no limit, or a wait on a card or plan. */
const RequestedEnd = ({
  until,
  endsAt,
  now,
  action,
}: {
  readonly until: SshUntil;
  readonly endsAt: number | null;
  readonly now: number;
  /** Beside the timer text: the owner's "Edit" of it, when they can change it. */
  readonly action: ReactElement | null;
}): ReactElement => {
  if (until.kind === 'hours' && endsAt !== null) {
    return (
      <>
        <TimerLine action={action}>
          <span className="font-mono text-meta leading-[1.4] text-dim">
            <b className="font-medium text-fg">
              For {until.hours} {until.hours === 1 ? 'hour' : 'hours'}
            </b>{' '}
            · ends {endsLabel(endsAt, now)} if approved now
          </span>
        </TimerLine>
        <RequestedTicks hours={until.hours} />
      </>
    );
  }
  if (until.kind === 'task' || until.kind === 'plan') {
    return (
      <TimerLine action={action}>
        <span className="font-mono text-meta leading-[1.4] text-dim">
          <b className="font-medium text-fg">Until {waitsTarget(until)} is done</b> · or cancelled
        </span>
      </TimerLine>
    );
  }
  return (
    <TimerLine action={action}>
      <span className="font-mono text-meta leading-[1.4] text-warn">
        <b className="font-medium">No limit</b> · until you revoke it
      </span>
    </TimerLine>
  );
};

/**
 * The grant swap (4a): what the agent holds now, an arrow with which way approving moves it, and
 * what approving makes, with the grant clock it would start and what it returns to afterwards.
 * Read without servers or levels: an agent holds SSH access or does not, for a time or with no
 * limit. The stacked phone layout turns the arrow down. Shared by the chat card and the Inbox.
 */
export const GrantSwap = ({
  swap,
  until,
  now,
  edit = null,
}: {
  readonly swap: AccessSwap;
  /** What approving makes: the timer asked for, or the owner's edit of it. */
  readonly until: SshUntil;
  readonly now: number;
  /** The owner can change the timer of a request waiting on them: whether it is changed, and how. */
  readonly edit?: {
    readonly edited: boolean;
    readonly onEdit: (until: SshUntil) => void;
    readonly onRestore: () => void;
  } | null;
}): ReactElement => (
  <div
    role="group"
    aria-label="What approving changes"
    className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] overflow-hidden rounded-control ring-1 ring-line-strong ring-inset max-[560px]:grid-cols-1"
  >
    <div className="grid min-w-0 content-start gap-[5px] bg-bg px-[11px] py-[9px]">
      <span className="text-meta leading-none font-medium text-dim">
        {swap.nowIsTemporary ? 'Now · temporary' : 'Now'}
      </span>
      <HoldingLine holding={swap.now} now={now} />
      {swap.nowReturns === null ? null : <ReturnsLine returns={swap.nowReturns} now={now} />}
    </div>
    <div className="grid place-content-center justify-items-center gap-[5px] border-x border-line bg-surface px-2.5 max-[560px]:grid-flow-col max-[560px]:justify-start max-[560px]:gap-2 max-[560px]:border-x-0 max-[560px]:border-y max-[560px]:px-[11px] max-[560px]:py-1.5">
      <span
        aria-hidden="true"
        className="font-mono text-[15px] leading-none text-dim max-[560px]:rotate-90"
      >
        →
      </span>
      <DirectionMark direction={swap.direction} />
    </div>
    <div className="grid min-w-0 content-start gap-[5px] bg-surface-2 px-[11px] py-[9px]">
      <span className="text-meta leading-none font-medium text-dim">If you approve</span>
      <RequestedEnd
        until={until}
        endsAt={swap.endsAt}
        now={now}
        action={
          edit === null ? null : (
            <EditTimer
              until={until}
              edited={edit.edited}
              now={now}
              onEdit={edit.onEdit}
              onRestore={edit.onRestore}
            />
          )
        }
      />
      <ReturnsLine returns={swap.returns} now={now} />
    </div>
  </div>
);
