import type { PlanWindow, TokensPerPercent } from '@shared/validation/PlanLimits';
import type { UsageAccount, UsageSummary } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';
import { formatUntil } from '@/lib/duration';

import { weekResetLine } from '../logic/account';
import { estimateMethod } from '../logic/estimate';
import {
  dayAndTime,
  dayMonth,
  formatPerPercent,
  formatUsageTokens,
  perPercentOf,
} from '../logic/format';
import { weeklyChart } from '../logic/weekly';
import { WeeklyChart } from './WeeklyChart';

/*
 * The page header (docs/mockups/usage.html, its header block): first the account line, whose
 * figures every number below is, then the 5-hour window, this week with its chart, and the
 * tokens-per-1% estimate. The two percentages are the live figures of the account in view (the
 * plan-limits source, which carries each account's), so the header and that account's own report
 * never disagree; the pace, the chart and the estimate come from the summary.
 */

/** The page header's first line: "Account · VPM Solutions · Week resets Wednesday 18:00". */
export const AccountLine = ({
  account,
  timeZone,
}: {
  readonly account: UsageAccount;
  readonly timeZone: string;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-[18px] py-2.5 text-label leading-[1.2] text-dim max-[700px]:px-3.5">
    <span>Account</span>
    <b className="text-row leading-[1.2] font-semibold text-fg">{account.name}</b>
    {account.isDefault ? <Badge size="sm">Default</Badge> : null}
    <span className="text-faint">{weekResetLine(account.weekResetsAt, timeZone)}</span>
  </div>
);

export const Label = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex items-baseline justify-between gap-2 text-label leading-[1.2] font-medium text-dim">
    {children}
  </div>
);

const Huge = ({
  children,
  hot = false,
  className,
}: {
  readonly children: ReactNode;
  readonly hot?: boolean;
  readonly className?: string;
}): ReactElement => (
  <div
    className={cx(
      'text-[36px] leading-none font-semibold tracking-[-0.035em] tabular-nums max-[700px]:text-[30px]',
      hot && 'text-warn',
      className,
    )}
  >
    {children}
  </div>
);

const Unit = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <small className="ml-1.5 text-body font-medium tracking-normal text-dim">{children}</small>
);

const Bar = ({ percent }: { readonly percent: number }): ReactElement => (
  <div className="h-1 overflow-hidden rounded-round bg-surface-2">
    <i
      className={cx('block h-full rounded-round', percent >= 80 ? 'bg-warn' : 'bg-acc')}
      style={{ width: `${clamp(percent, 0, 100)}%` }}
    />
  </div>
);

export const Sub = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="text-label leading-[1.45] text-dim [&_b]:font-medium [&_b]:text-fg">
    {children}
  </div>
);

const cell =
  'grid min-w-0 content-start gap-1.5 px-[18px] py-4 max-[700px]:px-3.5 max-[700px]:py-3';

/*
 * Whether no 5-hour window is open: the account's last report has one that has since reset, or
 * says 0% with no reset (the window starts with the next request). Either way the account has
 * used nothing of a window now.
 */
/** Whether a window's report says it has since reset: its percent is the window before. */
const windowEnded = (window: PlanWindow, now: number): boolean =>
  window.resetsAt !== null && Date.parse(window.resetsAt) <= now;

const noFiveHourWindow = (live: PlanWindow, now: number): boolean =>
  live.resetsAt === null ? live.percent === 0 : windowEnded(live, now);

const FiveHourBody = ({
  live,
  pace,
  now,
}: {
  readonly live: PlanWindow | null;
  readonly pace: number | null;
  readonly now: number;
}): ReactElement => {
  if (live === null) {
    return (
      <>
        <Huge className="text-dim">—</Huge>
        <Sub>No run on this account has reported this window yet.</Sub>
      </>
    );
  }
  if (noFiveHourWindow(live, now)) {
    return (
      <>
        <Huge>
          0<Unit>%</Unit>
        </Huge>
        <Bar percent={0} />
        <Sub>No window open. The next run on this account starts one.</Sub>
      </>
    );
  }
  return (
    <>
      <Huge>
        {live.percent}
        <Unit>%</Unit>
      </Huge>
      <Bar percent={live.percent} />
      <Sub>
        {live.resetsAt === null ? null : (
          <>
            Resets in <b>{formatUntil(Date.parse(live.resetsAt) - now)}</b>
          </>
        )}
        {pace === null
          ? null
          : `${live.resetsAt === null ? 'On' : ', on'} pace for ${Math.round(pace)}%`}
      </Sub>
    </>
  );
};

const FiveHour = ({
  live,
  pace,
  now,
}: {
  readonly live: PlanWindow | null;
  readonly pace: number | null;
  readonly now: number;
}): ReactElement => (
  <section aria-label="5-hour window" className={cell}>
    <Label>
      <span>5-hour window</span>
    </Label>
    <FiveHourBody live={live} pace={pace} now={now} />
  </section>
);

/** The weekly card's figure and the lines under it: the live percent, or the new week after a reset. */
const ThisWeekBody = ({
  live,
  pace,
  lastWeek,
  weekStart,
  timeZone,
  now,
}: {
  readonly live: PlanWindow | null;
  readonly pace: number | null;
  /** What last week came to, from the chart; null when there is no earlier week. */
  readonly lastWeek: string | null;
  /** Where the current weekly window starts (ISO), as the server rolled it from the last report. */
  readonly weekStart: string;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  if (live === null) {
    return (
      <>
        <Huge className="text-dim">—</Huge>
        <Sub>No run on this account has reported the weekly window yet.</Sub>
      </>
    );
  }
  const resets = live.resetsAt;
  // The report's window ended at or before the start of the current one (the server rolls the start
  // forward from the last report, shared/utils/weeklyWindow.ts): its percent is an earlier week's, and
  // the chart below has rolled to the current week. Nothing has reported that one yet, so it reads 0%
  // as the 5-hour card does, and the week it names is the chart's, not the report's.
  if (resets !== null && Date.parse(resets) <= Date.parse(weekStart)) {
    return (
      <>
        <Huge>
          0<Unit>%</Unit>
        </Huge>
        <Bar percent={0} />
        <Sub>
          A new week began {dayAndTime(weekStart, timeZone)}, {dayMonth(weekStart, timeZone)}. No
          run on this account has reported it yet. {lastWeek}
        </Sub>
      </>
    );
  }
  return (
    <>
      <Huge>
        {live.percent}
        <Unit>%</Unit>
      </Huge>
      <Bar percent={live.percent} />
      <Sub>
        {pace === null ? null : (
          <>
            On pace for{' '}
            <span className={cx(pace >= 80 && 'font-medium text-warn')}>{Math.round(pace)}%</span>{' '}
            at reset.{' '}
          </>
        )}
        {resets === null
          ? null
          : `Resets ${dayAndTime(resets, timeZone)}, in ${formatUntil(Date.parse(resets) - now)}. `}
        {lastWeek}
      </Sub>
    </>
  );
};

const ThisWeek = ({
  summary,
  live,
  timeZone,
  now,
}: {
  readonly summary: UsageSummary;
  readonly live: PlanWindow | null;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const pace = summary.sevenDay?.pace ?? null;
  const chart = weeklyChart(summary.weekly, summary.perPercent, pace);
  let lastWeek: string | null = null;
  if (chart.lastWeek !== null) {
    lastWeek =
      chart.unit === 'percent'
        ? `Last week ended at ${Math.round(chart.lastWeek)}%.`
        : `Last week used ${formatUsageTokens(chart.lastWeek)} tokens.`;
  }
  return (
    <section
      aria-label="This week"
      className={cx(
        cell,
        'grid-cols-[auto_minmax(0,1fr)] gap-x-[22px] border-l border-line',
        // on a phone the week takes the first row on its own, over the 5-hour and estimate cells
        'max-[700px]:col-span-full max-[700px]:row-start-1 max-[700px]:grid-cols-[minmax(0,1fr)] max-[700px]:border-b max-[700px]:border-l-0',
      )}
    >
      <div className="grid w-[150px] content-start gap-1.5 max-[700px]:w-auto">
        <Label>
          <span>This week</span>
        </Label>
        <ThisWeekBody
          live={live}
          pace={pace}
          lastWeek={lastWeek}
          weekStart={summary.weekly.start}
          timeZone={timeZone}
          now={now}
        />
      </div>
      <WeeklyChart
        chart={chart}
        start={summary.weekly.start}
        timeZone={timeZone}
        pacePercent={pace}
      />
    </section>
  );
};

const EstimateTag = (): ReactElement => (
  <span className="rounded-chip px-[5px] py-[3px] font-mono text-[10.5px] leading-none tracking-[0.06em] text-faint uppercase ring-1 ring-line ring-inset">
    estimate
  </span>
);

/** The estimate's figure split into number and unit: "1.9" and "M". */
const splitFigure = (tokens: number): [string, string] => {
  const shown = formatPerPercent(tokens);
  const match = /^([\d.]+)([kM]?)$/.exec(shown);
  return [match?.[1] ?? shown, match?.[2] ?? ''];
};

const NoAccount = (): ReactElement => (
  <>
    <Huge className="pt-1.5 text-[24px] text-dim">No account</Huge>
    <Sub>
      The estimate learns from each Claude account&apos;s own reports; add one in Settings ›
      Secrets.
    </Sub>
  </>
);

const Learning = ({ per }: { readonly per: TokensPerPercent }): ReactElement => (
  <>
    <Huge className="pt-1.5 text-[24px] text-dim">Learning</Huge>
    <Sub>
      {per.reports} of {per.needed} reports needed. {estimateMethod}
    </Sub>
    <div aria-hidden="true" className="mt-1 flex gap-[3px]">
      {Array.from({ length: per.needed }, (_, index) => (
        <i
          key={index}
          className={cx(
            'h-1 flex-1 rounded-[1px]',
            index < per.reports ? 'bg-acc' : 'bg-surface-2',
          )}
        />
      ))}
    </div>
  </>
);

const Calibrated = ({
  perPercent,
  per,
}: {
  readonly perPercent: number;
  readonly per: TokensPerPercent;
}): ReactElement => {
  const [figure, unit] = splitFigure(perPercent);
  return (
    <>
      <Tooltip content={estimateMethod}>
        <div tabIndex={0} className="w-fit">
          <Huge>
            ≈ {figure}
            <Unit>{unit}</Unit>
          </Huge>
        </div>
      </Tooltip>
      <Sub>
        About <b>{formatPerPercent(perPercent)}</b> tokens per 1% of the week, from{' '}
        <b>{per.reports} reports</b>
        {per.spread === null ? '.' : `, spread plus or minus ${formatPerPercent(per.spread)}.`}
      </Sub>
    </>
  );
};

const PerPercentBody = ({ per }: { readonly per: TokensPerPercent | null }): ReactElement => {
  if (per === null) {
    return <NoAccount />;
  }
  const perPercent = perPercentOf(per);
  return perPercent === null ? (
    <Learning per={per} />
  ) : (
    <Calibrated perPercent={perPercent} per={per} />
  );
};

const PerPercent = ({ per }: { readonly per: TokensPerPercent | null }): ReactElement => (
  <section aria-label="Tokens per 1% of the week" className={cx(cell, 'border-l border-line')}>
    <Label>
      <span>Tokens per 1% of the week</span>
      <EstimateTag />
    </Label>
    <PerPercentBody per={per} />
  </section>
);

interface UsageHeaderProps {
  readonly summary: UsageSummary;
  /** The live windows of the account in view: null until a run on it has reported them. */
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
  readonly timeZone: string;
  readonly now: number;
}

export const UsageHeader = ({ summary, live, timeZone, now }: UsageHeaderProps): ReactElement => (
  <div className="grid grid-cols-[170px_minmax(0,1fr)_250px] border-b border-line max-[700px]:grid-cols-2">
    <FiveHour live={live.fiveHour} pace={summary.fiveHour?.pace ?? null} now={now} />
    <ThisWeek summary={summary} live={live.sevenDay} timeZone={timeZone} now={now} />
    <PerPercent per={summary.perPercent} />
  </div>
);
