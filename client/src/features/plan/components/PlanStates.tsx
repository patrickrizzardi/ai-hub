import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { useAfterDelay } from '@/lib/useAfterDelay';
import { plural } from '@/lib/words';

import type { PlanFilter } from '../logic/filter';

const actionButton =
  'mt-3 min-h-[30px] cursor-pointer rounded-control border-0 bg-surface-2 px-3 py-[7px] text-label leading-none text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc max-[639px]:min-h-11';

export const LoadingPlans = (): ReactElement => {
  const slow = useAfterDelay(true, 1000);
  return (
    <div className="flex items-center justify-center gap-2 p-6 text-ui text-dim">
      {slow ? <Spinner size={14} label="Reading the plans" /> : null}
      Reading the plans…
    </div>
  );
};

export const ReadFailure = ({
  reason,
  onRetry,
}: {
  readonly reason: string;
  readonly onRetry: () => void;
}): ReactElement => (
  <div
    role="alert"
    className="max-w-[60ch] rounded-control bg-warn-soft p-3 text-ui leading-[1.45] shadow-[inset_0_0_0_1px_var(--color-warn-hair)]"
  >
    <b className="text-warn">The plans could not be read:</b> {reason}
    <br />
    <button type="button" onClick={onRetry} className={actionButton}>
      Try again
    </button>
  </div>
);

const emptyTitles: Readonly<Record<Exclude<PlanFilter, 'all'>, string>> = {
  doing: 'No plans are being worked right now',
  notStarted: 'No plans are waiting to start',
  done: 'No plans are done yet',
};

const restOf = (filter: Exclude<PlanFilter, 'all'>, counts: Record<PlanFilter, number>): string => {
  const doing = `${plural(counts.doing, 'plan')} ${counts.doing === 1 ? 'is' : 'are'} being worked`;
  const notStarted = `${counts.notStarted} ${counts.notStarted === 1 ? "hasn't" : "haven't"} started`;
  const done = `${plural(counts.done, 'plan')} ${counts.done === 1 ? 'is' : 'are'} done`;
  if (filter === 'done') {
    return `${doing} and ${notStarted}.`;
  }
  if (filter === 'doing') {
    return `${done} and ${notStarted}.`;
  }
  return `${doing} and ${counts.done} ${counts.done === 1 ? 'is' : 'are'} done.`;
};

export const FilterEmpty = ({
  filter,
  counts,
  onShowAll,
}: {
  readonly filter: Exclude<PlanFilter, 'all'>;
  readonly counts: Record<PlanFilter, number>;
  readonly onShowAll: () => void;
}): ReactElement => (
  <div className="px-4 py-6 text-center text-ui leading-normal text-dim">
    <b className="mb-1 block text-heading font-semibold text-fg">{emptyTitles[filter]}</b>
    {restOf(filter, counts)}
    <br />
    <button type="button" onClick={onShowAll} className={actionButton}>
      Show all plans
    </button>
  </div>
);
