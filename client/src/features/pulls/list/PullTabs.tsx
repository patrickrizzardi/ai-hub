import type { ReactElement } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import type { PullTab } from '../logic/pullListModel';

const tabWords: Record<PullTab, string> = { open: 'Open', merged: 'Merged', closed: 'Closed' };

const tabOrder: ReadonlyArray<PullTab> = ['open', 'merged', 'closed'];

interface PullTabsProps {
  readonly tab: PullTab;
  readonly counts: Record<PullTab, number>;
  readonly onTabChange: (tab: PullTab) => void;
}

export const PullTabs = ({ tab, counts, onTabChange }: PullTabsProps): ReactElement => (
  <SegmentedControl
    framed
    wide
    aria-label="Which pull requests"
    value={tab}
    onValueChange={onTabChange}
    segments={tabOrder.map((value) => ({
      value,
      label: (
        <>
          {tabWords[value]}
          <b className="ml-1.5 font-mono text-small font-medium">{counts[value]}</b>
        </>
      ),
    }))}
  />
);
