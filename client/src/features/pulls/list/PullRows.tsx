import type { ReactElement } from 'react';

import { Pager } from '@/components/ui/Pager';

import type { PullPage, PullTab } from '../logic/pullListModel';
import { tabNouns } from '../logic/pullListModel';
import { PullRow } from './PullRow';

interface PullRowsProps {
  readonly tab: PullTab;
  readonly page: PullPage;
  readonly showProject: boolean;
  readonly paged: boolean;
  readonly onPageChange: (page: number) => void;
  readonly now: Date;
  readonly label?: string;
}

export const PullRows = ({
  tab,
  page,
  showProject,
  paged,
  onPageChange,
  now,
  label = tabNouns[tab],
}: PullRowsProps): ReactElement => (
  <>
    <ul
      aria-label={label}
      className="m-0 list-none divide-y divide-line overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
    >
      {page.rows.map((listed) => (
        <PullRow
          key={`${listed.projectId}-${listed.pull.number}`}
          listed={listed}
          showProject={showProject}
          now={now}
        />
      ))}
    </ul>
    {paged && page.pageCount > 1 ? (
      <Pager
        noun={label}
        firstShown={page.firstShown}
        lastShown={page.lastShown}
        total={page.total}
        page={page.page}
        pageCount={page.pageCount}
        onPageChange={onPageChange}
      />
    ) : null}
  </>
);
