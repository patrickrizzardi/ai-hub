import type { WeekReport } from '@shared/validation/UsageStats';

import { formatPerPercent } from './format';

/*
 * How the page explains a share of the week (server/modules/claude/planLimitHistory.ts,
 * currentWeekReport): one wording for the header, the side panel and every "Of week" tooltip. Each
 * Claude account has its own week, from its own newest weekly report.
 */

/** How the share is worked out. */
export const estimateMethod =
  'The hub takes the newest weekly report of this account, counts the tokens the account used from the start of that weekly window up to the report, and splits the percentage the Claude CLI reported across rows by their share of those tokens.';

/** The side panel's opening: why there is an estimate at all, and whose this one is. */
export const estimateIntro = (accountName: string | null): string =>
  `Anthropic does not say how many tokens 1% of an account’s weekly limit is, so the hub splits the percent each account reports by token share.${accountName === null ? '' : ` This is the split for ${accountName}.`}`;

/** Why the split can lean one way. */
export const stoppedRunsNote =
  'Runs you stop part-way report no tokens, so shares of the week read slightly high in weeks with many stops.';

/** The tooltip on every "Of week" figure. */
export const weekShareTip = (week: WeekReport | null): string => {
  if (week === null) {
    return 'Shown once this account has a weekly report for the current week.';
  }
  return `An estimate of this share of the weekly limit: the ${week.percent}% the Claude CLI reported for the week, split by this row’s share of the week’s ${formatPerPercent(week.tokens)} tokens.`;
};
