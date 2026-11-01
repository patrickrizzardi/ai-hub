import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { Meter } from '@/components/ui/Meter';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { formatUntil } from '@/lib/duration';
import type { PlanLimits, PlanLimitsAnswer, PlanWindow } from '@shared/validation/PlanLimits';

import type { ApiError } from '../features/library/api/http';
import { useRequest } from '../features/library/api/http';
import { readRowUpdated } from '../features/library/api/rowUpdated';
import { useReconnectingSocket } from '../features/library/api/useReconnectingSocket';

/*
 * The top bar's plan meters: the Claude plan's 5-hour and weekly windows as the CLI last reported
 * them (GET /api/v1/plan-limits, server/modules/claude/planLimits.ts). A run reports them on every
 * request, so they move while agents work and hold still otherwise. A change arrives as a
 * `planLimits` rowUpdated on this hook's own socket, so the meters stay current on every page, and
 * every reopen after a gap re-reads them over GET.
 */

const planLimitsKey = ['planLimits'] as const;

export const usePlanLimits = (): UseQueryResult<PlanLimits | null, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: planLimitsKey,
    queryFn: async () => (await request<PlanLimitsAnswer>('GET', '/plan-limits')).limits,
  });
};

export const usePlanLimitsSocket = (): void => {
  const client = useQueryClient();
  useReconnectingSocket({
    onFrame: (data) => {
      const message = readRowUpdated(data);
      if (message?.kind === 'planLimits') {
        client.setQueryData<PlanLimits | null>(planLimitsKey, message.row);
      }
    },
    onOpen: (afterGap) => {
      if (afterGap) {
        inBackground(client.invalidateQueries({ queryKey: planLimitsKey }));
      }
    },
  });
};

const meterWidth = 'w-[150px] @max-[1560px]:w-[116px]';

const resetLine = (window: PlanWindow, now: number): string =>
  window.resetsAt === null ? '' : `resets in ${formatUntil(Date.parse(window.resetsAt) - now)}`;

const PlanMeter = ({
  label,
  tip,
  window,
  now,
}: {
  readonly label: string;
  readonly tip: string;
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

/** The 5-hour and weekly meters, or nothing until a run has reported the plan's windows. */
export const PlanMeters = (): ReactElement | null => {
  const limits = usePlanLimits();
  const now = useNow();
  const data = limits.data ?? null;
  if (data === null) {
    return null;
  }
  return (
    <>
      <PlanMeter
        label="5-hour"
        tip="How much of the plan's rolling 5-hour window is used, as of the last request an agent made. No limit: the plan does not cap this window."
        window={data.fiveHour}
        now={now}
      />
      <PlanMeter
        label="Weekly"
        tip="How much of the plan's 7-day window is used, as of the last request an agent made."
        window={data.sevenDay}
        now={now}
      />
    </>
  );
};
