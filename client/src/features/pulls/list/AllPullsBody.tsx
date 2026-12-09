import type { ReactElement } from 'react';

import { joinNames } from '../logic/allPullsModel';
import type { PullListAddress } from '../logic/pullListAddress';
import type { PullPage, PullTab } from '../logic/pullListModel';
import { PullAction, PullLoading, PullNote } from './PullNote';
import { PullRows } from './PullRows';

interface AllPullsBodyProps {
  readonly address: PullListAddress;
  readonly page: PullPage;
  readonly projectName: string | null;
  readonly loadingNames: ReadonlyArray<string>;
  readonly settledCount: number;
  readonly totalCount: number;
  readonly filtering: boolean;
  readonly nothingAnywhere: boolean;
  readonly everything: Record<PullTab, number>;
  readonly matchingCounts: Record<PullTab, number>;
  readonly label: string;
  readonly onPageChange: (page: number) => void;
  readonly onAddressChange: (address: PullListAddress) => void;
}

export const AllPullsBody = ({
  address,
  page,
  projectName,
  loadingNames,
  settledCount,
  totalCount,
  filtering,
  nothingAnywhere,
  everything,
  label,
  onPageChange,
  onAddressChange,
}: AllPullsBodyProps): ReactElement => {
  if (page.total > 0) {
    return (
      <PullRows
        tab={address.tab}
        page={page}
        showProject
        paged
        onPageChange={onPageChange}
        now={new Date()}
        label={label}
      />
    );
  }
  if (loadingNames.length > 0) {
    return (
      <PullLoading>
        Reading {joinNames(loadingNames)} from GitHub · {settledCount} of {totalCount} read
      </PullLoading>
    );
  }
  if (filtering) {
    const searched = address.query !== '';
    return (
      <PullNote>
        <span>
          <b>
            No {address.tab} pull requests{projectName === null ? '' : ` in ${projectName}`}
            {searched ? ` match “${address.query}”` : ''}.
          </b>
          {searched ? ' Search reads titles, numbers and rule names.' : ''}
        </span>
        <PullAction onPress={() => onAddressChange({ ...address, projectId: null, query: '' })}>
          {searched ? 'Clear search' : 'Show all projects'}
        </PullAction>
      </PullNote>
    );
  }
  if (nothingAnywhere) {
    return (
      <PullNote>
        <span>
          <b>No pull requests in any project yet.</b>
        </span>
      </PullNote>
    );
  }
  const elsewhere: PullTab = everything.merged > 0 ? 'merged' : 'closed';
  return (
    <PullNote>
      <span>
        <b>No {address.tab} pull requests in any project.</b>
      </span>
      {address.tab === 'open' ? (
        <PullAction onPress={() => onAddressChange({ ...address, tab: elsewhere })}>
          Show {elsewhere} · {everything[elsewhere]}
        </PullAction>
      ) : null}
    </PullNote>
  );
};
