import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { Panel } from '@/components/ui/Panel';
import { SearchBox } from '@/components/ui/SearchBox';

import { RAIL_ID } from '../../projects/RailTab';
import type { AllPulls } from '../api/useAllPulls';
import {
  chipLoadsOf,
  failedLoadsOf,
  filterListed,
  loadingNamesOf,
  openCountOf,
  scopeLineOf,
} from '../logic/allPullsModel';
import type { ProjectLoad } from '../logic/projectLoad';
import { cutProjectNamesOf, listedOf } from '../logic/projectLoad';
import type { PullListAddress } from '../logic/pullListAddress';
import { pullListAddressOf, pullListParamsOf } from '../logic/pullListAddress';
import type { PullTab } from '../logic/pullListModel';
import { cutNoticeOf, inTab, pageOf, tabCounts, tabNouns } from '../logic/pullListModel';
import { AllPullsBody } from './AllPullsBody';
import { FailedProjects } from './FailedProjects';
import { ProjectChips } from './ProjectChips';
import { PullCutNotice, PullFailure, PullLoading, PullNote } from './PullNote';
import { PullTabs } from './PullTabs';
import { sentenceEnd } from './sentenceEnd';

const AllPullsShell = ({
  githubCount,
  children,
}: {
  readonly githubCount: number;
  readonly children: ReactNode;
}): ReactElement => (
  <Panel aria-label="All pull requests">
    <div className="flex-none border-b border-line-solid bg-rail px-4 pt-3 pb-2.5 max-[520px]:px-3">
      <button
        type="button"
        onClick={() => document.getElementById(RAIL_ID)?.scrollIntoView({ block: 'start' })}
        className="mb-1 hidden min-h-11 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-ui text-acc hover:text-acc-2 max-[1040px]:flex"
      >
        <Icon name="left" size={14} />
        Projects
      </button>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="m-0 text-title leading-[1.25] font-semibold tracking-[-0.015em]">
          Pull requests
        </h1>
        <span className="font-mono text-small text-dim">
          all projects · {githubCount} on GitHub
        </span>
      </div>
    </div>
    <div
      className="min-h-0 flex-1 overflow-auto border-t border-line-solid"
      data-focus-landing
      tabIndex={-1}
    >
      <section className="@container mx-auto flex w-full max-w-[1000px] flex-col gap-3.5 px-7 pt-6 pb-14 outline-none max-sm:px-4 max-sm:pt-4 max-sm:pb-10">
        {children}
      </section>
    </div>
  </Panel>
);

interface ViewProps {
  readonly loads: ReadonlyArray<ProjectLoad>;
  readonly retry: (projectIds: ReadonlyArray<number>) => void;
  readonly address: PullListAddress;
  readonly go: (next: PullListAddress, replace?: boolean) => void;
}

const Tools = ({
  address,
  go,
  tabs,
  withSearch = true,
}: Pick<ViewProps, 'address' | 'go'> & {
  readonly tabs: ReactElement | null;
  readonly withSearch?: boolean;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-2.5">
    {withSearch ? (
      <SearchBox
        clearable
        aria-label="Search pull requests"
        placeholder="Search titles, numbers and rule names"
        value={address.query}
        onValueChange={(query) => go({ ...address, query }, true)}
        className="min-w-0 flex-1 basis-[260px]"
      />
    ) : null}
    {tabs}
  </div>
);

const FirstLoad = ({ loads, address, go }: Omit<ViewProps, 'retry'>): ReactElement => (
  <>
    <Tools address={address} go={go} tabs={null} />
    <ProjectChips
      loads={chipLoadsOf(loads)}
      projectId={address.projectId}
      allCount={null}
      allLoading
      onProjectChange={(projectId) => go({ ...address, projectId })}
    />
    <PullLoading>
      Reading pull requests from {loads.length} projects on GitHub · 0 of {loads.length} read
    </PullLoading>
  </>
);

const EveryProjectFailed = ({ loads, retry, address, go }: ViewProps): ReactElement => {
  const failed = failedLoadsOf(loads);
  const messages = new Set(failed.map((load) => load.message));
  const first = failed[0]?.message ?? '';
  return (
    <>
      <Tools address={address} go={go} tabs={null} />
      <PullFailure onRetry={() => retry(failed.map((load) => load.project.id))}>
        No project could be read: {sentenceEnd(first)}
        {messages.size === 1 ? ` The same answer came for all ${failed.length}.` : ''}
      </PullFailure>
    </>
  );
};

const ListView = ({
  loads,
  retry,
  address,
  go,
  requestedPage,
  onPageChange,
}: ViewProps & {
  readonly requestedPage: number;
  readonly onPageChange: (page: number) => void;
}): ReactElement => {
  const listed = listedOf(loads);
  const loadingNames = loadingNamesOf(loads);
  const everything = tabCounts(listed);
  const filtering = address.projectId !== null || address.query !== '';
  const matching = filterListed(listed, address.projectId, address.query);
  const page = pageOf(inTab(matching, address.tab), requestedPage);
  const projectName =
    loads.find((load) => load.project.id === address.projectId)?.project.name ?? null;
  const nothingAnywhere = everything.open + everything.merged + everything.closed === 0;
  const bareEmptyOpen =
    loadingNames.length === 0 && page.total === 0 && !filtering && !nothingAnywhere;
  const cutNotice = cutNoticeOf(address.tab, cutProjectNamesOf(loads, address.projectId));
  const openTotal = loads.reduce((sum, load) => sum + openCountOf(load), 0);
  return (
    <>
      <Tools
        address={address}
        go={go}
        withSearch={!bareEmptyOpen}
        tabs={
          <PullTabs
            tab={address.tab}
            counts={filtering ? tabCounts(matching) : everything}
            onTabChange={(tab: PullTab) => go({ ...address, tab })}
          />
        }
      />
      {bareEmptyOpen ? null : (
        <ProjectChips
          loads={chipLoadsOf(loads)}
          projectId={address.projectId}
          allCount={loadingNames.length === 0 ? openTotal : null}
          allLoading={loadingNames.length > 0}
          onProjectChange={(projectId) => go({ ...address, projectId })}
        />
      )}
      <FailedProjects failed={failedLoadsOf(loads)} onRetry={(projectId) => retry([projectId])} />
      {page.total > 0 || loadingNames.length > 0 ? (
        <p className="-mt-1 mb-0 text-small leading-[1.45] text-dim">
          {scopeLineOf(address.tab, projectName, address.query, loadingNames)}
        </p>
      ) : null}
      {cutNotice === null ? null : <PullCutNotice>{cutNotice}</PullCutNotice>}
      <AllPullsBody
        address={address}
        page={page}
        projectName={projectName}
        loadingNames={loadingNames}
        settledCount={loads.length - loadingNames.length}
        totalCount={loads.length}
        filtering={filtering}
        nothingAnywhere={nothingAnywhere}
        everything={everything}
        matchingCounts={tabCounts(matching)}
        label={`${tabNouns[address.tab]}, ${projectName ?? 'all projects'}`}
        onPageChange={onPageChange}
        onAddressChange={go}
      />
    </>
  );
};

export const AllPullsPage = ({ all }: { readonly all: AllPulls }): ReactElement => {
  const [params, setParams] = useSearchParams();
  const [requestedPage, setRequestedPage] = useState(1);
  const address = pullListAddressOf(params);
  const { loads, retry } = all;
  const go = (next: PullListAddress, replace = false): void => {
    setRequestedPage(1);
    setParams(pullListParamsOf(next), { replace });
  };
  const view = { loads, retry, address, go };
  const everyProjectLoading = loads.every((load) => load.kind === 'loading');
  const everyProjectFailed = loads.every((load) => load.kind === 'failed');
  if (loads.length === 0) {
    return (
      <AllPullsShell githubCount={0}>
        <PullNote>
          <span>
            <Icon name="info" size={14} className="mr-1.5 inline align-[-2px]" />
            <b>None of your projects is on GitHub, so there are no pull requests.</b> Projects
            without a GitHub repository land work on main with git_merge.
          </span>
        </PullNote>
      </AllPullsShell>
    );
  }
  let content: ReactElement = (
    <ListView {...view} requestedPage={requestedPage} onPageChange={setRequestedPage} />
  );
  if (everyProjectLoading) {
    content = <FirstLoad loads={loads} address={address} go={go} />;
  } else if (everyProjectFailed) {
    content = <EveryProjectFailed {...view} />;
  }
  return <AllPullsShell githubCount={loads.length}>{content}</AllPullsShell>;
};
