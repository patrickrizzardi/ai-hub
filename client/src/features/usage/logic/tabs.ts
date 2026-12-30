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

export const tabOf = (word: string | null): UsageTabId =>
  usageTabs.find((tab) => tab.id === word)?.id ?? 'spend';

export const tabParam = (tab: UsageTabId): string | null => (tab === 'spend' ? null : tab);
