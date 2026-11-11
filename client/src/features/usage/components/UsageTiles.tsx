import type { UsageSummary } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { weekShareTip } from '../logic/estimate';
import {
  compareLabel,
  formatUsageTokens,
  formatWeekShare,
  perPercentOf,
  tileChange,
} from '../logic/format';

/*
 * The four tiles under the header (docs/mockups/usage.html, `.tiles`): tokens, agent time, runs and
 * findings in the range, each with its change on the range before.
 */

const Change = ({
  value,
  previous,
  against,
}: {
  readonly value: number;
  readonly previous: number | null;
  readonly against: string;
}): ReactElement => {
  const change = tileChange(value, previous);
  return (
    <span className="text-small leading-[1.3] text-faint">
      {change.kind === 'none' ? 'No earlier range to compare' : null}
      {change.kind === 'empty' ? `None ${against}` : null}
      {change.kind === 'change' ? (
        <>
          <b className="font-mono font-medium text-dim">{change.text}</b> on {against}
        </>
      ) : null}
    </span>
  );
};

const Big = ({
  children,
  tip,
}: {
  readonly children: ReactNode;
  readonly tip?: string;
}): ReactElement => {
  const figure = (
    <span
      {...(tip === undefined ? {} : { tabIndex: 0 })}
      className="w-fit text-[26px] leading-none font-semibold tracking-[-0.03em] tabular-nums max-[700px]:text-[22px]"
    >
      {children}
    </span>
  );
  return tip === undefined ? figure : <Tooltip content={tip}>{figure}</Tooltip>;
};

const Small = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <small className="ml-1 text-ui font-medium tracking-normal text-dim">{children}</small>
);

/** The hairlines a tile draws by its place: four in a row, or two by two on a phone. */
const edges = [
  '',
  'border-l border-line',
  'border-l border-line max-[700px]:border-t max-[700px]:border-l-0',
  'border-l border-line max-[700px]:border-t',
] as const;

const Tile = ({
  name,
  place,
  children,
}: {
  readonly name: string;
  readonly place: 0 | 1 | 2 | 3;
  readonly children: ReactNode;
}): ReactElement => (
  <section
    aria-label={name}
    className={cx(
      'grid min-w-0 gap-1.5 px-[18px] pt-3 pb-3.5 max-[700px]:px-3.5 max-[700px]:pt-2.5 max-[700px]:pb-3',
      edges[place],
    )}
  >
    <span className="text-ui leading-[1.2] font-medium text-dim">{name}</span>
    {children}
  </section>
);

export const UsageTiles = ({
  summary,
  timeZone,
}: {
  readonly summary: UsageSummary;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles, perPercent } = summary;
  const against = compareLabel(summary.range, timeZone);
  const share = formatWeekShare(tiles.tokens.value, perPercent);
  const per = perPercentOf(perPercent);
  const whole = per !== null && tiles.tokens.value / per >= 99.95;
  return (
    <div className="grid grid-cols-4 border-b border-line max-[700px]:grid-cols-2">
      <Tile name="Tokens" place={0}>
        <Big tip={weekShareTip(perPercent)}>
          {formatUsageTokens(tiles.tokens.value)}
          {share === null ? null : <Small>{`${share} ${whole ? 'of limit' : 'of a week'}`}</Small>}
        </Big>
        <Change value={tiles.tokens.value} previous={tiles.tokens.previous} against={against} />
      </Tile>
      <Tile name="Time" place={1}>
        <Big tip="Agent-hours: every run’s wall time added, so runs side by side count twice">
          {(tiles.secs.value / 3600).toFixed(1)}
          <Small>agent-hours</Small>
        </Big>
        <Change value={tiles.secs.value} previous={tiles.secs.previous} against={against} />
      </Tile>
      <Tile name="Runs" place={2}>
        <Big>{tiles.runs.value}</Big>
        <Change value={tiles.runs.value} previous={tiles.runs.previous} against={against} />
      </Tile>
      <Tile name="Findings" place={3}>
        <Big tip="Problems the reviewers reported, every round counted">
          {tiles.findings.value}
          <Small>
            from {tiles.reviews.value} review{tiles.reviews.value === 1 ? '' : 's'}
          </Small>
        </Big>
        <Change value={tiles.findings.value} previous={tiles.findings.previous} against={against} />
      </Tile>
    </div>
  );
};
