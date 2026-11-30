/*
 * The Usage page's tabs (docs/mockups/usage.html, `TABS`): the order of the strip, each tab's name,
 * and how the address names one. Spend is the page as it began and is the one the address leaves
 * out (`?tab=` absent); an unknown word is Spend as well, so an old or mistyped link still opens.
 */

export const usageTabs = [
  { id: 'spend', label: 'Spend' },
  { id: 'quality', label: 'Quality' },
  { id: 'efficiency', label: 'Efficiency' },
  { id: 'tools', label: 'Tools' },
  { id: 'reliability', label: 'Reliability' },
  { id: 'rules', label: 'Rules and picker' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'trends', label: 'Trends' },
  { id: 'machine', label: 'Machine' },
] as const;

export type UsageTabId = (typeof usageTabs)[number]['id'];

/** The tab the address names; Spend for no word or one that is not a tab. */
export const tabOf = (word: string | null): UsageTabId =>
  usageTabs.find((tab) => tab.id === word)?.id ?? 'spend';

/** The address's `tab` value for a tab: null (absent) for Spend. */
export const tabParam = (tab: UsageTabId): string | null => (tab === 'spend' ? null : tab);
