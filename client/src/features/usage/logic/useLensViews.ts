import type { UsageLens } from '@shared/validation/UsageStats';
import { useState } from 'react';

import type { SortState } from '@/lib/sort';

const byTokens: SortState = { key: 'tokens', direction: 'desc' };

const eachLens = <Value>(make: () => Value): Record<UsageLens, Value> => ({
  agents: make(),
  chats: make(),
  tasks: make(),
  plans: make(),
});

export interface LensViews {
  readonly sort: (lens: UsageLens) => SortState;
  readonly setSort: (lens: UsageLens, sort: SortState) => void;
  readonly filter: (lens: UsageLens) => string;
  readonly setFilter: (lens: UsageLens, filter: string) => void;
  readonly openKeys: (lens: UsageLens) => ReadonlySet<string>;
  readonly toggle: (lens: UsageLens, key: string) => void;
  readonly closeAll: () => void;
}

export const useLensViews = (): LensViews => {
  const [sorts, setSorts] = useState(() => eachLens(() => byTokens));
  const [filters, setFilters] = useState(() => eachLens(() => 'all'));
  const [open, setOpen] = useState(() => eachLens((): ReadonlySet<string> => new Set()));
  return {
    sort: (lens) => sorts[lens],
    setSort: (lens, sort) => setSorts((held) => ({ ...held, [lens]: sort })),
    filter: (lens) => filters[lens],
    setFilter: (lens, filter) => setFilters((held) => ({ ...held, [lens]: filter })),
    openKeys: (lens) => open[lens],
    toggle: (lens, key) =>
      setOpen((held) => {
        const next = new Set(held[lens]);
        if (!next.delete(key)) {
          next.add(key);
        }
        return { ...held, [lens]: next };
      }),
    closeAll: () => setOpen(eachLens((): ReadonlySet<string> => new Set())),
  };
};
