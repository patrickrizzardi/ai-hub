import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { Meter } from '@/components/ui/Meter';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { formatUntil } from '@/lib/duration';
import type {
  AccountPlanLimits,
  PlanLimits,
  PlanLimitsAnswer,
  PlanWindow,
} from '@shared/validation/PlanLimits';

import type { ApiError } from '../features/library/api/http';
import { useRequest } from '../features/library/api/http';
import { readRowUpdated } from '../features/library/api/rowUpdated';
import { useGatedSocket } from '../features/library/api/useGatedSocket';
import { useSocketKeptQuery } from '@/lib/socketGate';

export const planLimitsKey = ['planLimits'] as const;

export const usePlanLimits = (): UseQueryResult<PlanLimitsAnswer, ApiError> => {
  const request = useRequest();
  const kept = useSocketKeptQuery('planLimits');
  return useQuery({
    queryKey: planLimitsKey,
    queryFn: async () => request<PlanLimitsAnswer>('GET', '/plan-limits'),
    ...kept,
  });
};

const withReport = (
  answer: PlanLimitsAnswer | undefined,
  row: PlanLimits,
  accountId: number | undefined,
): PlanLimitsAnswer | undefined =>
  answer === undefined
    ? undefined
    : {
        limits: row,
        accounts: answer.accounts.map((account) =>
          account.id === accountId ? { ...account, limits: row } : account,
        ),
      };

export const usePlanLimitsSocket = (): void => {
  const client = useQueryClient();
  useGatedSocket('planLimits', {
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'planLimits') {
        const known = client
          .getQueryData<PlanLimitsAnswer>(planLimitsKey)
          ?.accounts.some((account) => account.id === message.accountId);
        client.setQueryData<PlanLimitsAnswer>(planLimitsKey, (answer) =>
          withReport(answer, message.row, message.accountId),
        );
        if (known === false) {
          inBackground(client.invalidateQueries({ queryKey: planLimitsKey }));
        }
      }
    },
    onOpen: ({ reconnected }) => {
      if (reconnected) {
        inBackground(client.invalidateQueries({ queryKey: planLimitsKey }));
      }
    },
  });
};

const meterWidth = 'w-[150px] @max-[1560px]:w-[116px]';

const resetLine = (window: PlanWindow, now: number): string =>
  window.resetsAt === null ? '' : `resets in ${formatUntil(Date.parse(window.resetsAt) - now)}`;

export const reportingAccount = (answer: PlanLimitsAnswer): AccountPlanLimits | null =>
  answer.limits === null
    ? null
    : (answer.accounts.find(
        (account) => account.limits?.measuredAt === answer.limits?.measuredAt,
      ) ?? null);

const windowText = (window: PlanWindow | null): string =>
  window === null ? 'no limit' : `${window.percent}%`;

const otherAccounts = (
  answer: PlanLimitsAnswer,
  shown: AccountPlanLimits | null,
): ReadonlyArray<string> =>
  answer.accounts
    .filter((account) => account.id !== shown?.id)
    .map((account) =>
      account.limits === null
        ? `${account.name}: nothing reported yet`
        : `${account.name}: 5-hour ${windowText(account.limits.fiveHour)}, weekly ${windowText(account.limits.sevenDay)}`,
    );

const PlanMeter = ({
  label,
  tip,
  window,
  now,
}: {
  readonly label: string;
  readonly tip: ReactElement;
  readonly window: PlanWindow | null;
  readonly now: number;
}): ReactElement => (
  <Tooltip content={tip}>
    {window === null ? (
      <div tabIndex={0} className={`grid gap-1 ${meterWidth}`}>
        <div className="flex justify-between text-label leading-none font-medium text-dim">
          <span>{label}</span>
          <b className="font-medium text-fg">No limit</b>
        </div>
        <div className="h-1 rounded-round bg-surface-2" />
      </div>
    ) : (
      <div tabIndex={0}>
        <Meter
          className={meterWidth}
          label={label}
          value={window.percent}
          {...(window.resetsAt === null ? {} : { detail: resetLine(window, now) })}
        />
      </div>
    )}
  </Tooltip>
);

const meterTip = (
  what: string,
  shown: AccountPlanLimits | null,
  others: ReadonlyArray<string>,
): ReactElement => (
  <span className="grid gap-1.5">
    <span>{what}</span>
    {shown === null ? null : (
      <span>
        These are <b className="font-semibold">{shown.name}</b>’s figures, the account that reported
        last{shown.isDefault ? ' (the default)' : ''}.
      </span>
    )}
    {others.map((line) => (
      <span key={line} className="text-dim">
        {line}
      </span>
    ))}
  </span>
);

export const PlanMeters = (): ReactElement | null => {
  const answer = usePlanLimits();
  const now = useNow();
  const { data } = answer;
  if (data === undefined || data.limits === null) {
    return null;
  }
  const shown = reportingAccount(data);
  const others = otherAccounts(data, shown);
  return (
    <>
      {shown === null || data.accounts.length < 2 ? null : (
        <span
          title={`The meters show ${shown.name}`}
          className="max-w-[120px] truncate text-small leading-none text-dim @max-[1560px]:max-w-[90px]"
        >
          {shown.name}
        </span>
      )}
      <PlanMeter
        label="5-hour"
        tip={meterTip(
          "How much of the plan's rolling 5-hour window is used, as of the last request an agent made. No limit: the plan does not cap this window.",
          shown,
          others,
        )}
        window={data.limits.fiveHour}
        now={now}
      />
      <PlanMeter
        label="Weekly"
        tip={meterTip(
          "How much of the plan's 7-day window is used, as of the last request an agent made.",
          shown,
          others,
        )}
        window={data.limits.sevenDay}
        now={now}
      />
    </>
  );
};
