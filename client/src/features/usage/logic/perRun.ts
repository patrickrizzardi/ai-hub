import type { UsageSpread } from '@shared/validation/UsageStats';

import type { Stat } from './tableColumns';

/*
 * The per-run variants the Spend tables offer in their Columns menu (docs/mockups/usage.html, the
 * block that adds `tokV` and `secV` to every lens's columns): the average, the median and the 95th
 * percentile of the tokens and of the wall time of one run, read from the `spread` every row carries.
 * They are off until the menu turns them on. A row without a spread (it is optional in the contract)
 * has no figure in them, and sorts last.
 */

export const perRunKeys = [
  'tokensAvg',
  'tokensMedian',
  'tokensP95',
  'secsAvg',
  'secsMedian',
  'secsP95',
] as const;

export type PerRunKey = (typeof perRunKeys)[number];

export interface PerRunHead {
  readonly label: string;
  readonly tip: string;
  readonly figure: { readonly name: 'Tokens' | 'Time'; readonly stat: Stat };
  readonly of: 'tokens' | 'secs';
  readonly pick: keyof UsageSpread;
}

const half = 'Half the runs used less, half more';
const most = '95 runs in 100 used less than this';

export const perRunHeads: Readonly<Record<PerRunKey, PerRunHead>> = {
  tokensAvg: {
    label: 'Tokens/run',
    tip: 'Average tokens of one run',
    figure: { name: 'Tokens', stat: 'avg' },
    of: 'tokens',
    pick: 'avg',
  },
  tokensMedian: {
    label: 'Tokens/run med',
    tip: `Median tokens of one run. ${half}`,
    figure: { name: 'Tokens', stat: 'median' },
    of: 'tokens',
    pick: 'median',
  },
  tokensP95: {
    label: 'Tokens/run p95',
    tip: `95th percentile of tokens per run. ${most}`,
    figure: { name: 'Tokens', stat: 'p95' },
    of: 'tokens',
    pick: 'p95',
  },
  secsAvg: {
    label: 'Time/run',
    tip: 'Average wall time of one run',
    figure: { name: 'Time', stat: 'avg' },
    of: 'secs',
    pick: 'avg',
  },
  secsMedian: {
    label: 'Time/run med',
    tip: `Median wall time of one run. ${half}`,
    figure: { name: 'Time', stat: 'median' },
    of: 'secs',
    pick: 'median',
  },
  secsP95: {
    label: 'Time/run p95',
    tip: `95th percentile of one run’s wall time. ${most}`,
    figure: { name: 'Time', stat: 'p95' },
    of: 'secs',
    pick: 'p95',
  },
};

export interface HasSpread {
  readonly spread?: { readonly tokens: UsageSpread; readonly secs: UsageSpread } | undefined;
}

/** A row's value in a per-run column: null for a row the server sent without a spread. */
export const perRunValue = (row: HasSpread, key: PerRunKey): number | null => {
  const head = perRunHeads[key];
  return row.spread?.[head.of][head.pick] ?? null;
};

export const isPerRunKey = (key: string): key is PerRunKey => perRunKeys.some((one) => one === key);
