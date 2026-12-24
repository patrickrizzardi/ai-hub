import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import type { MenuItem } from '@/components/ui/Menu';
import { Menu } from '@/components/ui/Menu';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { openInNewTab } from '@/lib/hubPathLinks';
import { useAfterDelay } from '@/lib/useAfterDelay';
import type { MergeApproval } from '@shared/validation/Project';
import type { SessionPullRow, SessionPulls } from '@shared/validation/SessionPulls';

import { useSessionPulls } from '../../pulls/api/sessionPullsQueries';
import { useMergeSettings } from '../../pulls/api/useMergeSetting';
import { ALL_PULLS_PATH } from '../../pulls/list/PinnedAllPulls';
import { orderTime } from '../../pulls/logic/pullListModel';
import type { PrFilter } from '../../pulls/status/prStatusModel';
import {
  DEFAULT_PR_FILTER,
  filterCountsOf,
  hiddenOpenOf,
  inFilter,
  syncCueOf,
} from '../../pulls/status/prStatusModel';
import { SyncFailingNote, SyncText } from '../../pulls/status/SyncLine';
import { HeaderCountButton } from './HeaderCountButton';
import { SessionPullLink, SessionPullRowBody } from './SessionPullRow';

const SLOW_FIRST_OPEN_MS = 1000;

const filterWords: Record<PrFilter, string> = {
  ready: 'Ready to merge',
  open: 'Open',
  merged: 'Merged',
};

const filterOrder: ReadonlyArray<PrFilter> = ['ready', 'open', 'merged'];

const tryAgainClass =
  'inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-control border-0 bg-hover px-[11px] text-label font-medium text-fg ring-1 ring-line-strong ring-inset focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:h-11 max-sm:w-full max-sm:justify-center';

const linkClass =
  'text-label whitespace-nowrap text-acc no-underline focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:flex max-sm:min-h-11 max-sm:items-center';

const failureOf = (
  error: Error | null,
  projects: SessionPulls['projects'] | undefined,
): string | null => {
  if (error !== null) {
    return error.message;
  }
  const failed = (projects ?? []).filter((project) => project.state === 'failed');
  return failed.length === 0
    ? null
    : failed.map((project) => `${project.name}: ${project.error ?? 'no answer'}`).join('; ');
};

const footerLink = (pulls: SessionPulls['pulls']): { to: string; text: string } => {
  const names = new Map(pulls.map((pull) => [pull.projectId, pull.projectName]));
  const [only] = [...names];
  return names.size === 1 && only !== undefined
    ? { to: `/projects/${only[0]}/git`, text: `${only[1]}’s Git tab ›` }
    : { to: ALL_PULLS_PATH, text: 'All projects’ pull requests ›' };
};

const footnoteOf = (count: number, filter: PrFilter): string | null => {
  if (count === 0) {
    return null;
  }
  return filter === 'merged' ? 'Merged in this session.' : 'Rows open the PR’s proof.';
};

const EmptyBody = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: string;
}): ReactElement => (
  <div className="px-3.5 py-5 text-ui leading-normal text-prose">
    <b className="mb-1 block font-semibold text-fg">{title}</b>
    {children}
  </div>
);

export const SessionPullsButton = ({ sessionId }: { readonly sessionId: string }): ReactElement => {
  const query = useSessionPulls(sessionId);
  const now = new Date(useNow());
  const mergeOf = useMergeSettings();
  const [filter, setFilter] = useState<PrFilter>(DEFAULT_PR_FILTER);
  const slowFirstOpen = useAfterDelay(query.isPending, SLOW_FIRST_OPEN_MS);
  const loading = query.isPending;
  const pulls = query.data?.pulls ?? [];
  const mergeOfPull = (pull: SessionPullRow): MergeApproval | null => mergeOf(pull.projectId);
  const counts = filterCountsOf(pulls, mergeOfPull);
  const shown = [...inFilter(pulls, filter, mergeOfPull)].sort(
    (first, second) => orderTime(second) - orderTime(first),
  );
  const hidden = filter === 'ready' ? hiddenOpenOf(pulls, mergeOfPull) : null;
  const cue = syncCueOf(query.data?.projects ?? [], now);
  const failure = failureOf(query.error, query.data?.projects);
  const retry = (): void => inBackground(query.refetch());
  const link =
    pulls.length === 0
      ? { to: ALL_PULLS_PATH, text: 'All projects’ pull requests ›' }
      : footerLink(pulls);
  const items: Array<MenuItem> = shown.map((pull) => ({
    label: (
      <SessionPullRowBody
        pull={pull}
        sessionId={sessionId}
        merge={mergeOf(pull.projectId)}
        now={now}
      />
    ),
    reach: <SessionPullLink pull={pull} />,
    onSelect: () => {
      openInNewTab(`/projects/${pull.projectId}/pulls/${pull.number}`);
    },
  }));
  const emptyBody = ((): ReactElement | null => {
    if (loading || shown.length > 0) {
      return null;
    }
    if (pulls.length === 0) {
      return (
        <EmptyBody title="No pull requests from this session yet">
          When this session or an agent below it opens one, it shows here with its CI, proof and
          merge status.
        </EmptyBody>
      );
    }
    if (filter === 'ready') {
      return (
        <EmptyBody title="Nothing is ready to merge">
          Ready means open, not a draft, CI passed, and only your approval or the hub’s merge left.
        </EmptyBody>
      );
    }
    return (
      <EmptyBody title={filter === 'open' ? 'No open pull requests' : 'Nothing merged yet'}>
        {filter === 'open'
          ? 'Every pull request this session opened is merged or closed.'
          : 'Merged pull requests this session opened show here.'}
      </EmptyBody>
    );
  })();
  const countOf = (value: PrFilter): string => (loading ? '…' : String(counts[value]));
  return (
    <Menu
      aria-label="Pull requests of this session"
      align="end"
      width="w-[620px]"
      filled
      onOpenChange={(open) => {
        if (open) {
          setFilter(DEFAULT_PR_FILTER);
        }
      }}
      trigger={
        <HeaderCountButton
          icon="branch"
          label="PRs"
          count={loading ? '…' : counts.open}
          quiet={!loading && counts.open === 0}
          aria-label={
            loading
              ? 'Pull requests this session opened'
              : `${counts.open} open ${counts.open === 1 ? 'pull request' : 'pull requests'} this session opened`
          }
        />
      }
      header={
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <b className="text-label font-semibold">Pull requests</b>
            {!loading && pulls.length === 0 ? null : (
              <SegmentedControl
                framed
                arrows="horizontal"
                aria-label="Filter"
                value={filter}
                onValueChange={setFilter}
                segments={filterOrder.map((value) => ({
                  value,
                  label: (
                    <>
                      {filterWords[value]}
                      <b className="ml-1.5 font-mono text-small font-medium">{countOf(value)}</b>
                    </>
                  ),
                }))}
              />
            )}
            <span className="ml-auto max-sm:ml-0">
              <SyncText cue={cue} />
            </span>
          </div>
          <SyncFailingNote cue={cue} />
          {failure === null ? null : (
            <div
              role="alert"
              className="mx-3 mt-1 mb-2 flex items-start gap-2 rounded-control bg-crit-wash px-2.5 py-[9px] text-label leading-snug text-prose ring-1 ring-crit-edge ring-inset max-sm:flex-wrap"
            >
              <Icon name="warn" size={14} className="mt-0.5 flex-none text-crit" />
              <span className="min-w-0 flex-1 max-sm:basis-52">
                <b className="font-semibold text-fg">The hub could not read the pull requests:</b>{' '}
                {failure}.
              </span>
              <button
                type="button"
                data-menu-reach
                tabIndex={-1}
                onClick={retry}
                className={tryAgainClass}
              >
                <Icon name="retry" size={13} />
                Try again
              </button>
            </div>
          )}
          {slowFirstOpen ? (
            <div role="status" className="flex items-center gap-1.5 px-3.5 py-5 text-ui text-dim">
              <Spinner size={12} label="Loading pull requests" />
              Loading pull requests…
            </div>
          ) : null}
          {emptyBody}
        </div>
      }
      items={items}
      footer={
        <>
          {hidden === null ? null : (
            <div className="flex flex-wrap items-center gap-2 border-b border-dashed border-line-strong px-3 py-2.5 text-label">
              <Icon name="pauseCircle" size={13} />
              <span>{hidden.sentence}</span>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => setFilter('open')}
                className={`cursor-pointer border-0 bg-transparent p-0 ${linkClass}`}
              >
                Show all open ›
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 px-3 py-[9px] max-sm:py-0">
            <span>
              {footnoteOf(pulls.length, filter)}
            </span>
            <Link
              to={link.to}
              role="menuitem"
              tabIndex={-1}
              className={`ml-auto max-sm:ml-0 ${linkClass}`}
            >
              {link.text}
            </Link>
          </div>
        </>
      }
    />
  );
};
