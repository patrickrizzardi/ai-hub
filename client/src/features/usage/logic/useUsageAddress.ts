import type { UsageLens, UsageRangeName } from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { EfficiencyView, TrendMetric, TrendSplit } from '@shared/validation/UsageTabs';
import { efficiencyViews, trendMetrics, trendSplits } from '@shared/validation/UsageTabs';
import { useSearchParams } from 'react-router';

import { accountParamOf, idParamOf } from './account';
import type { HaikuPurposeWord } from './haikuPurpose';
import { purposeOf } from './haikuPurpose';
import type { UsageTabId } from './tabs';
import { tabOf } from './tabs';

/*
 * What the page keeps in its address (?tab=efficiency&view=model&account=3&range=last&lens=tasks&agent=12):
 * the tab (absent for Spend), the account (absent for the default), the range (absent for this
 * week), the Rules and picker tab's purpose of Haiku call (?purpose=naming; absent for the
 * relevance picker), Efficiency's view (absent for per agent), Trends' metric and split (?metric=time&split=model;
 * absent for tokens and per agent), and Spend's lens and open agent. A link or a
 * reload opens the same view, and a word the page does not know falls back to the default.
 * Changing one leaves the others where they are.
 */

export const rangeOf = (word: string | null): UsageRangeName =>
  usageRanges.find((range) => range === word) ?? 'week';

export const lensOf = (word: string | null): UsageLens =>
  usageLenses.find((lens) => lens === word) ?? 'agents';

export const efficiencyViewOf = (word: string | null): EfficiencyView =>
  efficiencyViews.find((view) => view === word) ?? 'agent';

export const trendMetricOf = (word: string | null): TrendMetric =>
  trendMetrics.find((metric) => metric === word) ?? 'tokens';

export const trendSplitOf = (word: string | null): TrendSplit =>
  trendSplits.find((split) => split === word) ?? 'agent';

export const agentOf = idParamOf;

export interface UsageAddress {
  readonly tab: UsageTabId;
  readonly accountId: number | null;
  readonly range: UsageRangeName;
  readonly lens: UsageLens;
  readonly efficiencyView: EfficiencyView;
  readonly purpose: HaikuPurposeWord;
  readonly metric: TrendMetric;
  readonly split: TrendSplit;
  readonly openId: number | null;
  /** Sets or (with null) removes each named parameter, keeping the rest. */
  readonly set: (changes: Record<string, string | null>) => void;
}

export const useUsageAddress = (): UsageAddress => {
  const [params, setParams] = useSearchParams();
  const lens = lensOf(params.get('lens'));
  return {
    tab: tabOf(params.get('tab')),
    accountId: accountParamOf(params.get('account')),
    range: rangeOf(params.get('range')),
    lens,
    efficiencyView: efficiencyViewOf(params.get('view')),
    purpose: purposeOf(params.get('purpose')),
    metric: trendMetricOf(params.get('metric')),
    split: trendSplitOf(params.get('split')),
    openId: lens === 'agents' ? agentOf(params.get('agent')) : null,
    set: (changes) => {
      setParams(
        (held) => {
          const next = new URLSearchParams(held);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null) {
              next.delete(key);
            } else {
              next.set(key, value);
            }
          }
          return next;
        },
        { replace: true },
      );
    },
  };
};
