import type { ReactElement } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import type { GitPullTab } from './gitTabs';
import { gitPullTabs } from './gitTabs';

const tabWords: Record<GitPullTab, string> = {
  ready: 'Ready to merge',
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

export const GitPullTabs = ({
  tab,
  counts,
  onTabChange,
}: {
  readonly tab: GitPullTab;
  readonly counts: Record<GitPullTab, number>;
  readonly onTabChange: (tab: GitPullTab) => void;
}): ReactElement => (
  <SegmentedControl
    framed
    wide
    aria-label="Which pull requests"
    value={tab}
    onValueChange={onTabChange}
    segments={gitPullTabs.map((value) => ({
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
