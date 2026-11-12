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

/*
 * What the page hands each tab's view: the address, the account in view and what it reads with, the
 * clock and the zone, whether the page is laid out for a phone, the tables' memory of their search,
 * chip, order and columns, and the two changes every tab makes (another tab, another account).
 */
export interface ViewProps {
  readonly address: UsageAddress;
  readonly place: AccountInView;
  readonly timeZone: string;
  readonly now: number;
  readonly phone: boolean;
  readonly tables: TableViews;
  /** Another account: reads everything again and closes what was open. */
  readonly onAccountChange: (accountId: number) => void;
}

/**
 * A tab's loading line and its failure, in live regions: the failure is why the accounts could not
 * be read, else why the tab's own answer could not be. With the accounts unread nothing else is
 * read, so the failure is all there is to say.
 */
export const TabStatus = ({
  what,
  place,
  answer,
}: {
  /** The tab, in "Loading <what>". */
  readonly what: string;
  readonly place: AccountInView;
  readonly answer: UseQueryResult;
}): ReactElement => (
  <ReadStatus
    loading={answer.data === undefined ? `Loading ${what}` : null}
    failure={place.failed ?? (answer.error === null ? null : readFailure(answer.error))}
  />
);

/** The header and the tiles of Spend, or the line saying why they are not there. */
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
