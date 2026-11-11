import type { TokensPerPercent } from '@shared/validation/PlanLimits';

import { formatPerPercent } from './format';

/*
 * How the page explains the tokens-per-1% estimate (server/modules/claude/planLimitHistory.ts,
 * tokensPerPercent): one wording for the header, the side panel and every "Of week" tooltip. Each
 * Claude account has its own estimate, learned from its own reports and tokens.
 */

/** How the estimate is worked out, as the estimator does it. */
export const estimateMethod =
  'For each weekly report of 5% or more, the hub counts the tokens this account used from the start of its weekly window up to the report; it adds those up across the reports and divides by the percentages the Claude CLI reported.';

/** The side panel's opening: why there is an estimate at all, and whose this one is. */
export const estimateIntro = (accountName: string | null): string =>
  `Anthropic does not say how many tokens 1% of an account’s weekly limit is, so the hub learns it for each account from that account’s own reports.${accountName === null ? '' : ` This is the estimate for ${accountName}.`}`;

/** Why the estimate can lean one way. */
export const stoppedRunsNote =
  'Runs you stop part-way report no tokens, so shares of the week read slightly high in weeks with many stops.';

/** The tooltip on every "Of week" figure. */
export const weekShareTip = (per: TokensPerPercent | null): string => {
  if (per === null) {
    return 'Shown once the hub has plan-limit reports from a Claude account to learn from.';
  }
  if (per.state === 'learning' && per.reports >= per.needed) {
    return `The hub has ${per.reports} plan-limit reports, but their weeks hold no counted tokens yet, so it has no estimate to show.`;
  }
  if (per.state === 'learning' || per.tokensPer1 === null) {
    return `Shown once the hub has ${per.needed} plan-limit reports to learn from; it has ${per.reports} so far.`;
  }
  return `An estimate of this share of the weekly limit: its tokens divided by about ${formatPerPercent(per.tokensPer1)} tokens per 1%, learned from ${per.reports} plan-limit reports.`;
};
