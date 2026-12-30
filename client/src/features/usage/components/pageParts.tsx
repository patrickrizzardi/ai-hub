import type { UsageSummary } from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import type { AccountInView } from '../api/useAccountInView';
import { readFailure } from '../api/queries';
import type { TableViews } from '../logic/useTableViews';
import type { UsageAddress } from '../logic/useUsageAddress';
import { ReadStatus } from './Notes';
import { UsageHeader } from './UsageHeader';
import { UsageTiles } from './UsageTiles';
import type { PlanWindow } from '@shared/validation/PlanLimits';

export interface ViewProps {
  readonly address: UsageAddress;
  readonly place: AccountInView;
  readonly timeZone: string;
  readonly now: number;
  readonly phone: boolean;
  readonly tables: TableViews;
  readonly onAccountChange: (accountId: number) => void;
}

export const TabStatus = ({
  what,
  place,
  answer,
}: {
  readonly what: string;
  readonly place: AccountInView;
  readonly answer: UseQueryResult;
}): ReactElement => (
  <ReadStatus
    loading={answer.data === undefined ? `Loading ${what}` : null}
    failure={place.failed ?? (answer.error === null ? null : readFailure(answer.error))}
  />
);

export const SummaryFigures = ({
  summary,
  live,
  timeZone,
  now,
}: {
  readonly summary: UseQueryResult<UsageSummary>;
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  if (summary.data === undefined) {
    return (
      <ReadStatus
        loading="Loading usage"
        failure={summary.error === null ? null : readFailure(summary.error)}
      />
    );
  }
  return (
    <>
      <UsageHeader summary={summary.data} live={live} timeZone={timeZone} now={now} />
      <UsageTiles summary={summary.data} timeZone={timeZone} />
    </>
  );
};
