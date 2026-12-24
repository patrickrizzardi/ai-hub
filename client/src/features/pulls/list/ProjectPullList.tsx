import type { ReactElement } from 'react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { Pager } from '@/components/ui/Pager';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { inBackground } from '@/lib/background';
import { useAfterDelay } from '@/lib/useAfterDelay';

import type { Project } from '../../library/api/types';
import { useProjectPulls } from '../api/pullListQueries';
import { useMergeSettings } from '../api/useMergeSetting';
import { cutNoticeOf, pageOf } from '../logic/pullListModel';
import { loadOf } from '../logic/projectLoad';
import type { GitPullTab } from '../status/gitTabs';
import { gitTabCounts, gitTabOf, gitTabParamsOf, inGitTab } from '../status/gitTabs';
import { GitPullTabs } from '../status/GitPullTabs';
import { syncCueOf } from '../status/prStatusModel';
import { SyncFailingNote, SyncText } from '../status/SyncLine';
import { PullAction, PullCutNotice, PullFailure, PullLoading, PullNote } from './PullNote';
import { PullTable } from './PullTable';
import { sentenceEnd } from './sentenceEnd';

const SLOW_FIRST_OPEN_MS = 1000;

const tabNouns: Record<GitPullTab, string> = {
  ready: 'Pull requests ready to merge',
  open: 'Open pull requests',
  merged: 'Merged pull requests',
  closed: 'Pull requests closed without merging',
};

const tabLines: Record<GitPullTab, string> = {
  ready:
    'Ready to merge: open, not a draft, CI passed, and only your approval or the hub’s merge left.',
  open: 'Open pull requests, newest update first.',
  merged: 'Merged pull requests, newest merge first.',
  closed: 'Pull requests closed without merging, newest first.',
};

const proofLine =
  'Each opens its proof: the drives, the paths they reached and the door verdict. A rule sync from the hub opens its changed files on GitHub.';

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
  const mergeOf = useMergeSettings();
  const slowFirstOpen = useAfterDelay(query.isPending, SLOW_FIRST_OPEN_MS);
  const tab = gitTabOf(params);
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
        {slowFirstOpen ? <PullLoading>Loading pull requests…</PullLoading> : null}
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
            it shows here with its door verdict and its drives.
          </span>
        </PullNote>
      </>,
    );
  }
  const counts = gitTabCounts(load.listed, mergeOf);
  const chooseTab = (next: GitPullTab): void => {
    setRequestedPage(1);
    setParams(gitTabParamsOf(next));
  };
  const page = pageOf(inGitTab(load.listed, tab, mergeOf), requestedPage);
  const cutNotice = cutNoticeOf(
    tab === 'ready' ? 'open' : tab,
    load.closedTruncated ? [project.name] : [],
  );
  const elsewhere: GitPullTab = counts.merged > 0 ? 'merged' : 'closed';
  const cue = syncCueOf([{ syncedAt: load.syncedAt, syncFailing: load.syncFailing }], now);
  return section(
    <>
      <SectionHead
        description={proofLine}
        tabs={<GitPullTabs tab={tab} counts={counts} onTabChange={chooseTab} />}
      />
      <div className="-mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="m-0 text-small leading-[1.45] text-dim">{tabLines[tab]}</p>
        <SyncText cue={cue} />
      </div>
      <SyncFailingNote cue={cue} />
      {cutNotice === null ? null : <PullCutNotice>{cutNotice}</PullCutNotice>}
      {page.total === 0 ? (
        <PullNote>
          <span>
            <b>{tab === 'ready' ? 'Nothing is ready to merge.' : `No ${tab} pull requests.`}</b>
          </span>
          {(tab === 'ready' || tab === 'open') &&
          counts.open + counts.merged + counts.closed > 0 ? (
            <PullAction
              onPress={() => chooseTab(tab === 'ready' && counts.open > 0 ? 'open' : elsewhere)}
            >
              Show {tab === 'ready' && counts.open > 0 ? 'open' : elsewhere} ·{' '}
              {counts[tab === 'ready' && counts.open > 0 ? 'open' : elsewhere]}
            </PullAction>
          ) : null}
        </PullNote>
      ) : (
        <>
          <PullTable rows={page.rows} now={now} label={tabNouns[tab]} />
          {page.pageCount > 1 ? (
            <Pager
              noun={tabNouns[tab]}
              firstShown={page.firstShown}
              lastShown={page.lastShown}
              total={page.total}
              page={page.page}
              pageCount={page.pageCount}
              onPageChange={setRequestedPage}
            />
          ) : null}
        </>
      )}
    </>,
  );
};
