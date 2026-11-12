import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  AgentUsageDetail,
  AgentUsageRow,
  AgentUsageRun,
  UsageLens,
  UsageRangeName,
  UsageReport,
} from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef } from 'react';

import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { formatUsdMicros } from '@/lib/duration';

import { estimateIntro, estimateMethod, stoppedRunsNote, weekShareTip } from '../logic/estimate';
import {
  dayAndTime,
  dayMonth,
  formatPerPercent,
  formatUsageSecs,
  formatUsageTokens,
  formatWeekShare,
  perPercentOf,
  rangeWords,
  runTime,
  verificationChip,
} from '../logic/format';
import { ModelChip } from './ModelChip';
import { LiveRegion, LoadingLine } from './Notes';
import { StatusBadge } from './StatusBadge';

/*
 * The right-hand column (docs/mockups/usage.html, `.side`): with no agent open, how the share of the
 * week is worked out and the plan-limit reports it learns from; with one open, that agent's figures,
 * its most common findings and its runs, newest first.
 */

const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section aria-label={title} className="grid gap-2">
    <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">{title}</h3>
    {children}
  </section>
);

const Hint = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-label leading-normal text-dim [&_b]:font-medium [&_b]:text-fg">
    {children}
  </p>
);

const panel = 'grid content-start gap-[18px] px-4 pt-4 pb-6';

/** "Fri 14:36" within the last week, "6 Nov" before it. */
const reportTime = (iso: string, timeZone: string, now: number): string =>
  now - Date.parse(iso) < 6 * 86_400_000 ? dayAndTime(iso, timeZone) : dayMonth(iso, timeZone);

const ReportRow = ({
  report,
  timeZone,
  now,
}: {
  readonly report: UsageReport;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const row = (
    <div
      {...(report.sample ? {} : { tabIndex: 0 })}
      className={cx(
        'grid grid-cols-[86px_1fr_auto_auto] gap-2.5 border-b border-line py-[7px] text-dim',
        !report.sample && 'opacity-60',
      )}
    >
      <span>{reportTime(report.measuredAt, timeZone, now)}</span>
      <span>
        <b className="font-medium text-fg">{report.percent}%</b>
      </span>
      <span>{report.tokens === null ? '—' : formatPerPercent(report.tokens)}</span>
      <span>
        <b className="font-medium text-fg">
          {report.tokensPer1 === null ? '—' : formatPerPercent(report.tokensPer1)}
        </b>
      </span>
    </div>
  );
  return report.sample ? (
    row
  ) : (
    <Tooltip
      content={
        report.resetsAt === null
          ? 'Not counted: the report did not say when the week resets'
          : 'Not counted: under 5% of the week, too little to divide by'
      }
    >
      {row}
    </Tooltip>
  );
};

interface EstimatePanelProps {
  readonly lens: UsageLens;
  /** The account in view, whose estimate and reports these are. */
  readonly accountName: string | null;
  readonly per: TokensPerPercent | null;
  readonly reports: ReadonlyArray<UsageReport>;
  readonly timeZone: string;
  readonly now: number;
}

/** What the estimate stands at: no account, still learning, or its figure. */
const EstimateStanding = ({ per }: { readonly per: TokensPerPercent | null }): ReactElement => {
  if (per === null) {
    return <>You have no Claude account for it to learn from.</>;
  }
  const perPercent = perPercentOf(per);
  if (perPercent === null && per.reports >= per.needed) {
    return (
      <>{`It has ${per.reports} such reports, but their weeks hold no counted tokens yet, so it shows no share.`}</>
    );
  }
  if (perPercent === null) {
    return (
      <>{`It needs ${per.needed} such reports before it shows any share; it has ${per.reports}.`}</>
    );
  }
  return (
    <>
      Across {per.reports} reports that is about <b>{formatPerPercent(perPercent)}</b> per 1%
      {per.spread === null ? '' : `, give or take ${formatPerPercent(per.spread)}`}, so every “of
      week” figure on this page is an estimate.
    </>
  );
};

/** The column with no agent open: how the estimate works, and its reports. */
export const EstimatePanel = ({
  lens,
  accountName,
  per,
  reports,
  timeZone,
  now,
}: EstimatePanelProps): ReactElement => {
  const learning = per !== null && perPercentOf(per) === null;
  return (
    <div className={panel}>
      <Section title="How the share of the week is worked out">
        <Hint>
          {estimateIntro(accountName)} {estimateMethod} <EstimateStanding per={per} />{' '}
          {stoppedRunsNote}
        </Hint>
      </Section>
      <Section title={`Plan-limit reports${learning ? `, ${per.reports} of ${per.needed}` : ''}`}>
        {reports.length === 0 ? (
          <Hint>
            No weekly report from this account yet. A run on it reports one with every request it
            makes.
          </Hint>
        ) : (
          <div className="grid font-mono text-small leading-none">
            <div className="grid grid-cols-[86px_1fr_auto_auto] gap-2.5 border-b border-line py-[7px] font-sans text-micro font-medium text-faint">
              <span>When</span>
              <span>Weekly</span>
              <span>Tokens</span>
              <span>Per 1%</span>
            </div>
            {reports.map((report) => (
              <ReportRow key={report.id} report={report} timeZone={timeZone} now={now} />
            ))}
          </div>
        )}
      </Section>
      <Hint>
        {lens === 'agents'
          ? 'Pick an agent to see its runs and the findings it reports most.'
          : 'Open a row to see the agents beneath it.'}
      </Hint>
    </div>
  );
};

/** A chat with no title: named after the agent when the run is the chat itself. */
const chatName = (run: AgentUsageRun, agentName: string): string => {
  if (run.chat.title !== null) {
    return run.chat.title;
  }
  return run.chat.sessionId === run.sessionId ? `Chat with ${agentName}` : 'Untitled chat';
};

const RunRow = ({
  run,
  agentName,
  timeZone,
  now,
}: {
  readonly run: AgentUsageRun;
  readonly agentName: string;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const chip = verificationChip(
    run.live,
    run.verification?.verdict ?? null,
    run.verification?.findings ?? 0,
  );
  const what =
    run.task === null
      ? chatName(run, agentName)
      : `${run.task.title}${run.verification === null ? '' : `, round ${run.verification.round}`}`;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-[3px] border-b border-line py-2 text-label">
      <span className="truncate">{what}</span>
      {chip === null ? null : <StatusBadge chip={chip} />}
      <div className="col-span-full flex items-center gap-2.5 font-mono text-meta leading-none text-faint">
        <span>{runTime(run.at, timeZone, now)}</span>
        <span className="flex-1" />
        <span>{formatUsageTokens(run.tokens)}</span>
        <span>{formatUsageSecs(run.secs)}</span>
      </div>
    </li>
  );
};

const Figures = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-[7px] text-ui [&_dd]:m-0 [&_dd]:text-right [&_dd]:font-mono [&_dd]:tabular-nums [&_dt]:text-dim">
    {children}
  </dl>
);

const Tipped = ({
  tip,
  children,
}: {
  readonly tip: string;
  readonly children: ReactNode;
}): ReactElement => (
  <Tooltip content={tip}>
    <dd tabIndex={0}>{children}</dd>
  </Tooltip>
);

interface AgentDetailProps {
  readonly detail: AgentUsageDetail | undefined;
  /** The name to head the panel with while its detail loads. */
  readonly name: string;
  readonly failed: string | null;
  readonly per: TokensPerPercent | null;
  readonly range: UsageRangeName;
  readonly timeZone: string;
  readonly now: number;
  readonly onClose: () => void;
  /** Whether the page is laid out for a phone, where the list is hidden behind the detail. */
  readonly phone: boolean;
  /** Counts the times the user opened an agent; each one moves focus into the panel. */
  readonly focusSignal: number;
}

const DetailHead = ({
  name,
  model,
  onClose,
  phone,
  focusSignal,
}: {
  readonly name: string;
  readonly model: AgentUsageDetail['agent'] | null;
  readonly onClose: () => void;
  readonly phone: boolean;
  readonly focusSignal: number;
}): ReactElement => {
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // Opening an agent puts focus in its panel: the heading, or on a phone, where the list is hidden,
  // the control that returns to it. A detail opened by the address (a reload, a link) leaves focus alone.
  useEffect(() => {
    if (focusSignal > 0) {
      (phone ? back : heading).current?.focus();
    }
  }, [focusSignal]);
  return (
    <div className="flex items-start justify-between gap-2.5">
      <div className="grid gap-2">
        <button
          ref={back}
          type="button"
          aria-label="Back to Agents"
          onClick={onClose}
          className="hidden min-h-10 items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-dim max-[700px]:inline-flex"
        >
          <Icon name="left" size={16} />
          Agents
        </button>
        <h2
          ref={heading}
          tabIndex={-1}
          className="m-0 text-title leading-[1.25] font-semibold tracking-[-0.015em]"
        >
          {name}
        </h2>
        {model === null ? null : (
          <span>
            <ModelChip row={model} />
          </span>
        )}
      </div>
      <IconButton
        aria-label="Close details"
        onClick={onClose}
        className="size-[30px] max-[700px]:hidden"
      >
        <Icon name="close" size={16} />
      </IconButton>
    </div>
  );
};

/** One agent opened from its row or its dot. */
export const AgentDetail = ({
  detail,
  name,
  failed,
  per,
  range,
  timeZone,
  now,
  onClose,
  phone,
  focusSignal,
}: AgentDetailProps): ReactElement => {
  const words = rangeWords[range];
  const inRange = range === 'week' || range === 'last' ? `in ${words}` : words;
  const head = (
    <DetailHead
      name={detail?.agent.name ?? name}
      model={detail?.agent ?? null}
      onClose={onClose}
      phone={phone}
      focusSignal={focusSignal}
    />
  );
  // The panel's own live regions: loading and "did not run" are polite, a failure interrupts.
  let status: ReactElement | null = null;
  let body: ReactElement | null = null;
  if (failed === null && detail === undefined) {
    status = (
      <span className="flex items-center gap-2 text-label text-dim">
        <LoadingLine name={name} />
      </span>
    );
  } else if (failed === null && detail?.row === null) {
    status = (
      <Hint>
        {detail.agent.name} did not run {inRange}.
      </Hint>
    );
  } else if (failed === null && detail !== undefined && detail.row !== null) {
    body = (
      <AgentFigures
        detail={detail}
        row={detail.row}
        per={per}
        inRange={inRange}
        timeZone={timeZone}
        now={now}
      />
    );
  }
  return (
    <div className={panel}>
      {head}
      <LiveRegion role="status">{status}</LiveRegion>
      <LiveRegion role="alert">{failed === null ? null : <Hint>{failed}</Hint>}</LiveRegion>
      {body}
    </div>
  );
};

const AgentFigures = ({
  detail,
  row,
  per,
  inRange,
  timeZone,
  now,
}: {
  readonly detail: AgentUsageDetail;
  readonly row: AgentUsageRow;
  readonly per: TokensPerPercent | null;
  readonly inRange: string;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const { breakdown } = detail;
  const { reviewer } = row;
  const finished = reviewer?.finished ?? 0;
  const share = formatWeekShare(row.tokens, per);
  const most = detail.findings[0]?.count ?? 1;
  return (
    <>
      <Figures>
        <dt>Runs</dt>
        <dd>{row.runs}</dd>
        <dt>Tokens</dt>
        <Tipped
          tip={`Input ${formatUsageTokens(breakdown.input)}, output ${formatUsageTokens(breakdown.output)}, cache reads ${formatUsageTokens(breakdown.cacheRead)}, cache writes ${formatUsageTokens(breakdown.cacheWrite)}; thinking ${formatUsageTokens(breakdown.thinking)}, part of output`}
        >
          {formatUsageTokens(row.tokens)}
        </Tipped>
        <dt>Of week</dt>
        <Tipped tip={weekShareTip(per)}>
          {share ?? <span className="text-faint">learning</span>}
        </Tipped>
        <dt>Time</dt>
        <dd>{formatUsageSecs(row.secs)}</dd>
        <dt>Per run</dt>
        <dd>
          {formatUsageTokens(row.tokensPerRun)} · {formatUsageSecs(row.secsPerRun)}
        </dd>
        <dt>Cost</dt>
        <dd className="text-faint">{formatUsdMicros(row.costMicros)}</dd>
        {reviewer === null ? null : (
          <>
            <dt>Findings</dt>
            <dd>{reviewer.findings}</dd>
            <dt>Rounds to pass</dt>
            <dd>{reviewer.rounds === null ? '·' : reviewer.rounds.toFixed(1)}</dd>
          </>
        )}
      </Figures>
      <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-fg shadow-[inset_2px_0_0_var(--color-acc)]">
        {reviewer === null || reviewer.foundAny === null || reviewer.perRun === null ? (
          <>
            {row.name} used <b className="font-semibold">{Math.round(row.share * 100)}%</b> of the
            tokens {inRange}, {formatUsageTokens(row.tokensPerRun)} a run over {row.runs} runs.
          </>
        ) : (
          <>
            {row.name} found something in{' '}
            <b className="font-semibold">{Math.round(reviewer.foundAny * 100)}%</b> of its{' '}
            {finished} finished runs {inRange}, {reviewer.perRun.toFixed(2)} findings per run, at{' '}
            {formatUsageTokens(row.tokensPerRun)} tokens a run.
          </>
        )}
      </div>
      {reviewer === null ? null : (
        <Section title="Most common findings">
          {detail.findings.length === 0 ? (
            <Hint>No findings {inRange}.</Hint>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {detail.findings.map((finding) => (
                <li
                  key={finding.text}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-[3px] text-label leading-[1.5]"
                >
                  <span>{finding.text}</span>
                  <span className="font-mono text-dim">
                    {finding.count} {finding.count === 1 ? 'time' : 'times'}
                  </span>
                  <span className="col-span-full h-[3px] overflow-hidden rounded-round bg-surface-2">
                    <i
                      className="block h-full rounded-round bg-acc-2 opacity-60"
                      style={{ width: `${(finding.count / most) * 100}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      <Section title="Runs, newest first">
        <ul className="m-0 grid list-none p-0">
          {detail.runs.map((run) => (
            <RunRow
              key={run.sessionId}
              run={run}
              agentName={row.name}
              timeZone={timeZone}
              now={now}
            />
          ))}
        </ul>
        {detail.moreRuns > 0 ? (
          <Hint>
            And {detail.moreRuns} older run{detail.moreRuns === 1 ? '' : 's'}.
          </Hint>
        ) : null}
      </Section>
    </>
  );
};
