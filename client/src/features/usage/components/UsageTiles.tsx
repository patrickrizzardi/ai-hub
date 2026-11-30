import type { UsageSummary } from '@shared/validation/UsageStats';
import type { ReactElement } from 'react';

import { weekShareTip } from '../logic/estimate';
import type { TileChange } from '../logic/format';
import {
  compareLabel,
  formatUsageTokens,
  formatWeekShare,
  weekSharePercent,
  tileChange,
} from '../logic/format';
import { Tiles } from './Tiles';

/*
 * The four tiles under the header (docs/mockups/usage.html, `.tiles`): tokens, agent time, runs and
 * findings in the range, each with its change on the range before.
 */

export const UsageTiles = ({
  summary,
  timeZone,
}: {
  readonly summary: UsageSummary;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = summary;
  const week = summary.week?.report ?? null;
  const share = formatWeekShare(tiles.tokens.value, week);
  const percent = weekSharePercent(tiles.tokens.value, week);
  const whole = percent !== null && percent >= 99.95;
  const change = (tile: { readonly value: number; readonly previous: number | null }): TileChange =>
    tileChange(tile.value, tile.previous);
  return (
    <Tiles
      against={compareLabel(summary.range, timeZone)}
      tiles={[
        {
          name: 'Tokens',
          value: formatUsageTokens(tiles.tokens.value),
          unit: share === null ? undefined : `${share} ${whole ? 'of limit' : 'of a week'}`,
          tip: weekShareTip(week),
          change: change(tiles.tokens),
        },
        {
          name: 'Time',
          value: (tiles.secs.value / 3600).toFixed(1),
          unit: 'agent-hours',
          tip: 'Agent-hours: every run’s wall time added, so runs side by side count twice',
          change: change(tiles.secs),
        },
        { name: 'Runs', value: tiles.runs.value, change: change(tiles.runs) },
        {
          name: 'Findings',
          value: tiles.findings.value,
          unit: `from ${tiles.reviews.value} review${tiles.reviews.value === 1 ? '' : 's'}`,
          tip: 'Problems the reviewers reported, every round counted',
          change: change(tiles.findings),
        },
      ]}
    />
  );
};
