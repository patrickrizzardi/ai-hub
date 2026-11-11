import type { UsageLens, UsageRangeName } from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { rangeLabels } from '../logic/format';

/*
 * The toolbar over the list (docs/mockups/usage.html, `.tools`): which lens the list is, with each
 * lens's count, the range, and the search box. The filter chips sit under it, in `chips`.
 */

const lensLabels: Readonly<Record<UsageLens, string>> = {
  agents: 'Agents',
  chats: 'Chats',
  tasks: 'Tasks',
  plans: 'Plans',
};

interface UsageToolbarProps {
  readonly lens: UsageLens;
  readonly onLensChange: (lens: UsageLens) => void;
  /** Each lens's row count in the range; undefined while it loads. */
  readonly counts: Readonly<Record<UsageLens, number | undefined>>;
  readonly range: UsageRangeName;
  readonly onRangeChange: (range: UsageRangeName) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly chips: ReactNode;
}

export const UsageToolbar = ({
  lens,
  onLensChange,
  counts,
  range,
  onRangeChange,
  query,
  onQueryChange,
  chips,
}: UsageToolbarProps): ReactElement => (
  <>
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-[18px] py-3">
      <SegmentedControl
        aria-label="View by"
        framed
        value={lens}
        onValueChange={onLensChange}
        segments={usageLenses.map((one) => ({
          value: one,
          label: (
            <>
              {lensLabels[one]}
              <em className="ml-1.5 font-mono text-micro text-faint not-italic">
                {counts[one] ?? '·'}
              </em>
            </>
          ),
        }))}
      />
      <SegmentedControl
        aria-label="Range"
        framed
        value={range}
        onValueChange={onRangeChange}
        segments={usageRanges.map((one) => ({ value: one, label: rangeLabels[one] }))}
      />
      <span className="flex-1" />
      <SearchBox
        aria-label={`Search ${lens}`}
        placeholder={`Search ${lens}`}
        value={query}
        onValueChange={onQueryChange}
        className="w-60"
      />
    </div>
    {chips}
  </>
);
