import type { ReactElement } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import type { PullTab } from '../logic/pullListModel';
import { pullTabs } from '../logic/pullListModel';

const tabWords: Record<PullTab, string> = {
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

export const GitPullTabs = ({
  tab,
  counts,
  onTabChange,
}: {
  readonly tab: PullTab;
  readonly counts: Record<PullTab, number>;
  readonly onTabChange: (tab: PullTab) => void;
}): ReactElement => (
  <SegmentedControl
    framed
    wide
    aria-label="Which pull requests"
    value={tab}
    onValueChange={onTabChange}
    segments={pullTabs.map((value) => ({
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
