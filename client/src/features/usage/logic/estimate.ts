import type { WeekReport } from '@shared/validation/UsageStats';

import { formatPerPercent } from './format';

export const estimateMethod =
  'The hub takes the newest weekly report of this account, counts the tokens the account used from the start of that weekly window up to the report, and splits the percentage the Claude CLI reported across rows by their share of those tokens.';

export const estimateIntro = (accountName: string | null): string =>
  `Anthropic does not say how many tokens 1% of an account’s weekly limit is, so the hub splits the percent each account reports by token share.${accountName === null ? '' : ` This is the split for ${accountName}.`}`;

export const stoppedRunsNote =
  'Runs you stop part-way report no tokens, so shares of the week read slightly high in weeks with many stops.';

export const weekShareTip = (week: WeekReport | null): string => {
  if (week === null) {
    return 'Shown once this account has a weekly report for the current week.';
  }
  return `An estimate of this share of the weekly limit: the ${week.percent}% the Claude CLI reported for the week, split by this row’s share of the week’s ${formatPerPercent(week.tokens)} tokens.`;
};
