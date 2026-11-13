import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { AccessSwap, Direction, Holding, Returns } from '../logic/accessRequest';
import { directionText } from '../logic/accessRequest';
import { endsLabel, timeLeftLabel } from '../logic/grantClock';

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
  if (holding.kind === 'noLimit') {
    return <span className="font-mono text-meta text-dim">Standing · no limit</span>;
  }
  return (
    <span className="font-mono text-meta leading-[1.4] text-dim">
      <b className="font-medium text-fg">{timeLeftLabel(holding.msLeft)}</b> · ends{' '}
      {endsLabel(holding.endsAt, now)}
    </span>
  );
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
      {returns.holding.kind === 'noLimit'
        ? 'no limit'
        : `ends ${endsLabel(returns.holding.endsAt, now)}`}
      )
    </span>
  );
};

/** One tick per hour of the requested grant, all of it still ahead; the longest grants share ticks. */
const RequestedTicks = ({ hours }: { readonly hours: number }): ReactElement => {
  const count = Math.min(Math.max(hours, 1), 24);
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

/**
 * The grant swap (4a): what the agent holds now, an arrow with which way approving moves it, and
 * what approving makes, with the grant clock it would start and what it returns to afterwards.
 * Read without servers or levels: an agent holds SSH access or does not, for a time or with no
 * limit. The stacked phone layout turns the arrow down. Shared by the chat card and the Inbox.
 */
export const GrantSwap = ({
  swap,
  hours,
  now,
}: {
  readonly swap: AccessSwap;
  readonly hours: number | null;
  readonly now: number;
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
      {hours === null || swap.endsAt === null ? (
        <span className="font-mono text-meta leading-[1.4] text-warn">
          <b className="font-medium">No limit</b> · until you revoke it
        </span>
      ) : (
        <>
          <span className="font-mono text-meta leading-[1.4] text-dim">
            <b className="font-medium text-fg">
              For {hours} {hours === 1 ? 'hour' : 'hours'}
            </b>{' '}
            · ends {endsLabel(swap.endsAt, now)} if approved now
          </span>
          <RequestedTicks hours={hours} />
        </>
      )}
      <ReturnsLine returns={swap.returns} now={now} />
    </div>
  </div>
);
