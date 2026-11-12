import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { describeFailure } from '@/lib/failure';

import type { BudgetRow } from '../api/types';
import { overRows } from '../logic/budget';
import type { Names } from '../logic/names';
import { CleanupSlot } from './CleanupSlot';

/** "in ai-hub", or "with no project" for the session that has none. */
export const whereText = (projectId: number | null, names: Names): string =>
  projectId === null ? 'with no project' : `in ${names.project(projectId)}`;

/**
 * The page's over-budget banner (docs/mockups/notes.html): it names the agent furthest over and
 * where, and how many more are over. It shows only while someone is over a budget that is on (an
 * Off budget has no overage, so `overRows` is empty). It says every note still loads, since the
 * budget only stops an agent adding new always-on notes. On the Notes tab it links to the Budget tab.
 */
export const OverBanner = ({
  rows,
  names,
  onSeeBudget,
}: {
  /** Undefined while the overview loads, when nobody can be said to be over. */
  readonly rows: ReadonlyArray<BudgetRow> | undefined;
  readonly names: Names;
  /** Present on the Notes tab only: the Budget tab has no use for a link to itself. */
  readonly onSeeBudget?: () => void;
}): ReactElement | null => {
  const [first, ...others] = overRows(rows ?? []);
  if (first === undefined) {
    return null;
  }
  return (
    <div className="grid gap-2 px-[18px] pt-2.5 max-[640px]:px-3.5">
      <Banner tone="warn" role="status">
        <b>{names.agent(first.agentId)}</b> is over its always-on budget{' '}
        {whereText(first.projectId, names)} by{' '}
        <b className="font-mono">{first.usedTokens - first.budgetTokens}</b> tokens (
        <span className="font-mono">
          {first.usedTokens} / {first.budgetTokens}
        </span>
        ).{others.length === 0 ? '' : ` And ${others.length} more over budget.`} Every note still
        loads; the budget stops it adding new always-on notes.{' '}
        <span className="inline-flex flex-wrap items-center gap-2 align-middle">
          <CleanupSlot row={first} names={names} />
          {onSeeBudget === undefined ? null : (
            <Button variant="ghost" size="sm" onClick={onSeeBudget}>
              See budget
            </Button>
          )}
        </span>
      </Banner>
    </div>
  );
};

/**
 * What the over-budget banner's place shows when the overview could not be read: nobody can be
 * said to be under budget then, so a silent gap would hide an overage. Try again reads it again.
 */
export const OverBannerFailed = ({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}): ReactElement => (
  <div className="grid gap-2 px-[18px] pt-2.5 max-[640px]:px-3.5">
    <Banner tone="crit" role="alert">
      <b>Couldn’t check the always-on budget.</b> {describeFailure(error).message} Any agent over
      its budget is not shown.{' '}
      <Button variant="ghost" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </Banner>
  </div>
);
