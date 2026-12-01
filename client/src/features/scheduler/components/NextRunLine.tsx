import type { ScheduleInput } from '@shared/validation/Scheduler';
import type { ReactElement, ReactNode } from 'react';

import { describeFailure } from '@/lib/failure';

import { usePreview } from '../api/queries';
import { clockLabel, nextRunWords } from '../logic/words';

const Line = ({
  lead,
  strong,
  rest,
}: {
  readonly lead: string;
  readonly strong: ReactNode;
  readonly rest?: ReactNode;
}): ReactElement => (
  <div
    role="status"
    className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-control bg-surface px-3 py-[9px] text-ui ring-1 ring-line ring-inset"
  >
    <span className="text-dim">{lead}</span>
    <b className="font-semibold">{strong}</b>
    {rest === undefined ? null : <span className="text-dim">{rest}</span>}
  </div>
);

/**
 * The "Next run" sentence under every schedule (docs/mockups frame 9): the next due time in words,
 * read from the hub's preview of the draft. While the draft is not a schedule it says what to fix.
 */
export const NextRunLine = ({
  schedule,
  timeZone,
  now,
  advanced,
}: {
  /** The draft as the contract's schedule; null while it has a problem. */
  readonly schedule: ScheduleInput | null;
  readonly timeZone: string;
  readonly now: Date;
  readonly advanced: boolean;
}): ReactElement => {
  const preview = usePreview(schedule, timeZone);
  if (schedule === null) {
    return (
      <Line
        lead="Next run"
        strong={<span className="font-normal text-dim">—</span>}
        rest={`fix the ${advanced ? 'expression' : 'schedule'} to see it`}
      />
    );
  }
  if (preview.isError) {
    return (
      <Line
        lead="Next run"
        strong={<span className="font-normal text-dim">—</span>}
        rest={describeFailure(preview.error).message}
      />
    );
  }
  const [first, second, third] = preview.data?.nextRunAt ?? [];
  if (first === undefined) {
    return <Line lead="Next run" strong={<span className="font-normal text-dim">…</span>} />;
  }
  const words = nextRunWords(first, now, timeZone);
  // the start time, never a limit: "in under a minute · 14:05", "in 2 days · Mon 1 Dec 09:00"
  const start = `${words.relative} · ${words.clock}`;
  const zone = `your time zone (${timeZone})`;
  if (schedule.kind === 'once') {
    return <Line lead="Next run" strong={start} rest={`then the job turns itself off · ${zone}`} />;
  }
  const following = [second, third]
    .filter((at): at is string => at !== undefined)
    .map((at) => clockLabel(new Date(at), timeZone));
  const rest =
    schedule.kind === 'everyNHours' && following.length > 0
      ? `then ${following.join(', ')}… · ${zone}`
      : zone;
  return <Line lead="Next run" strong={start} rest={rest} />;
};
