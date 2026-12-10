import type { ReactElement } from 'react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { inBackground } from '@/lib/background';

import type { Project } from '../../library/api/types';
import { useProjectPulls } from '../api/pullListQueries';
import { pullListAddressOf, pullListParamsOf } from '../logic/pullListAddress';
import type { PullTab } from '../logic/pullListModel';
import { cutNoticeOf, inTab, pageOf, tabCounts } from '../logic/pullListModel';
import { loadOf } from '../logic/projectLoad';
import { PullAction, PullCutNotice, PullFailure, PullLoading, PullNote } from './PullNote';
import { PullRows } from './PullRows';
import { PullTabs } from './PullTabs';
import { sentenceEnd } from './sentenceEnd';

const tabLines: Record<PullTab, string> = {
  open: 'Open pull requests, newest update first.',
  merged: 'Merged pull requests, newest merge first.',
  closed: 'Pull requests closed without merging, newest first.',
};

const proofLine =
  'Each opens its proof: the drives, the paths they reached and the dry-run verdict. A rule sync from the hub opens its changed files on GitHub.';

const SECTION_ID = 'g-pulls';

const SectionHead = ({
  description,
  tabs,
}: {
  readonly description: string;
  readonly tabs?: ReactElement;
}): ReactElement => (
  <ZoneHeader
    id={SECTION_ID}
    tone="plain"
    icon="branch"
    title="Pull requests"
    description={description}
    {...(tabs === undefined ? {} : { actions: tabs, actionsFullOnPhone: true })}
  />
);

export const ProjectPullList = ({ project }: { readonly project: Project }): ReactElement => {
  const query = useProjectPulls(project.id);
  const [params, setParams] = useSearchParams();
  const [requestedPage, setRequestedPage] = useState(1);
  const address = pullListAddressOf(params);
  const load = loadOf(project, query);
  const now = new Date();
  const section = (children: ReactElement | Array<ReactElement>): ReactElement => (
    <section aria-labelledby={SECTION_ID} className="@container flex flex-col gap-3.5">
      {children}
    </section>
  );
  if (load.kind === 'loading') {
    return section(
      <>
        <SectionHead description={proofLine} />
        <PullLoading>Loading {project.name}’s pull requests from GitHub</PullLoading>
      </>,
    );
  }
  if (load.kind === 'failed') {
    return section(
      <>
        <SectionHead description={proofLine} />
        <PullFailure onRetry={() => inBackground(query.refetch())}>
          {project.name}’s pull requests could not be loaded: {sentenceEnd(load.message)}
        </PullFailure>
      </>,
    );
  }
  if (load.kind === 'noGithub') {
    return section(
      <>
        <SectionHead description="Pull requests live on GitHub." />
        <PullNote>
          <span>
            <Icon name="info" size={14} className="mr-1.5 inline align-[-2px]" />
            <b>{project.name} has no GitHub repository, so it has no pull requests.</b> Its agents
            land work on main with git_merge instead, and its rule syncs land on main the same way,
            so none show here. Attaching a repository is an agent’s request that waits for you in
            the Inbox.
          </span>
        </PullNote>
      </>,
    );
  }
  if (load.listed.length === 0) {
    return section(
      <>
        <SectionHead description={proofLine} />
        <PullNote>
          <span>
            <b>No pull requests yet.</b> When one of {project.name}’s agents opens a pull request,
            it shows here with its dry-run verdict and its drives.
          </span>
        </PullNote>
      </>,
    );
  }
  const counts = tabCounts(load.listed);
  const { tab } = address;
  const chooseTab = (next: PullTab): void => {
    setRequestedPage(1);
    setParams(pullListParamsOf({ ...address, tab: next }));
  };
  const page = pageOf(inTab(load.listed, tab), requestedPage);
  const cutNotice = cutNoticeOf(tab, load.closedTruncated ? [project.name] : []);
  const elsewhere: PullTab = counts.merged > 0 ? 'merged' : 'closed';
  return section(
    <>
      <SectionHead
        description={proofLine}
        tabs={<PullTabs tab={tab} counts={counts} onTabChange={chooseTab} />}
      />
      <p className="-mt-1 mb-0 text-small leading-[1.45] text-dim">{tabLines[tab]}</p>
      {cutNotice === null ? null : <PullCutNotice>{cutNotice}</PullCutNotice>}
      {page.total === 0 ? (
        <PullNote>
          <span>
            <b>No {tab} pull requests.</b>
          </span>
          {tab === 'open' && counts.merged + counts.closed > 0 ? (
            <PullAction onPress={() => chooseTab(elsewhere)}>
              Show {elsewhere} · {counts[elsewhere]}
            </PullAction>
          ) : null}
        </PullNote>
      ) : (
        <PullRows
          tab={tab}
          page={page}
          showProject={false}
          paged={tab !== 'open'}
          onPageChange={setRequestedPage}
          now={now}
        />
      )}
    </>,
  );
};
