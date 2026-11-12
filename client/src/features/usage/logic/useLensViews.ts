import type { UsageLens } from '@shared/validation/UsageStats';
import { useState } from 'react';

import type { SortState } from '@/lib/sort';

/*
 * What the user has done to each lens's list, kept per lens so switching away and back finds it as
 * it was: its column order, its filter chip, and which rows are expanded. The search text is the
 * page's, and clears when the lens changes. An expanded row stays expanded across a range change:
 * its key is the row's id, so it stays open while the row is still in the range. An account change
 * closes every expanded row.
 */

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
  /** Closes every expanded row of every lens (another account's rows are other rows). */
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
