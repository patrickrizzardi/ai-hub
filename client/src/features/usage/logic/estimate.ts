import type { TokensPerPercent } from '@shared/validation/PlanLimits';

import { formatPerPercent } from './format';

/*
 * How the page explains the tokens-per-1% estimate (server/modules/claude/planLimitHistory.ts,
 * tokensPerPercent): one wording for the header, the side panel and every "Of week" tooltip.
 */

/** How the estimate is worked out, as the estimator does it. */
export const estimateMethod =
  'For each weekly report of 5% or more, the hub counts the tokens used from the start of the weekly window up to the report; it adds those up across the reports and divides by the percentages the Claude CLI reported.';

/** Why the estimate can lean one way. */
export const stoppedRunsNote =
  'Runs you stop part-way report no tokens, so shares of the week read slightly high in weeks with many stops.';

/** The tooltip on every "Of week" figure. */
export const weekShareTip = (per: TokensPerPercent | null): string => {
  if (per === null) {
    return 'Shown once the hub has plan-limit reports from your default Claude account to learn from.';
  }
  if (per.state === 'learning' && per.reports >= per.needed) {
    return `The hub has ${per.reports} plan-limit reports, but their weeks hold no counted tokens yet, so it has no estimate to show.`;
  }
  if (per.state === 'learning' || per.tokensPer1 === null) {
    return `Shown once the hub has ${per.needed} plan-limit reports to learn from; it has ${per.reports} so far.`;
  }
  return `An estimate of this share of the weekly limit: its tokens divided by about ${formatPerPercent(per.tokensPer1)} tokens per 1%, learned from ${per.reports} plan-limit reports.`;
};
