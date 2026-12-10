import type { ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { Menu } from '@/components/ui/Menu';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import type { SessionPulls } from '@shared/validation/SessionPulls';

import { useSessionPulls } from '../../pulls/api/sessionPullsQueries';
import { ALL_PULLS_PATH } from '../../pulls/list/PinnedAllPulls';
import { clockOf } from '../../pulls/logic/pullListModel';
import { HeaderCountButton } from './HeaderCountButton';
import { SessionPullItem } from './SessionPullItem';

const tryAgainClass =
  'inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-control border-0 bg-hover px-[11px] text-label font-medium text-fg ring-1 ring-line-strong ring-inset focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:h-11 max-sm:w-full max-sm:justify-center';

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

/**
 * The header's way to the proof of each open or draft pull request the session, the agents below
 * it and its hand-off chain opened: the count on the button (from its last read), and a menu of
 * them with each one's verdict. Every open of the menu reads GitHub again. Like Images and
 * Artifacts, it is absent until there is one.
 */
export const SessionPullsButton = ({
  sessionId,
}: {
  readonly sessionId: string;
}): ReactElement | null => {
  const query = useSessionPulls(sessionId);
  const navigate = useNavigate();
  const now = useNow();
  const pulls = query.data?.pulls ?? [];
  const count = pulls.length;
  if (count === 0) {
    return null;
  }
  const failure = failureOf(query.error, query.data?.projects);
  const retry = (): void => inBackground(query.refetch());
  const reading = query.isFetching;
  const readAt = clockOf(new Date(query.dataUpdatedAt));
  const link = footerLink(pulls);
  return (
    <Menu
      aria-label="Open pull requests of this session"
      align="end"
      width="w-[560px]"
      filled
      onOpenChange={(open) => {
        if (open) {
          retry();
        }
      }}
      trigger={
        <HeaderCountButton
          icon="branch"
          label="PRs"
          count={count}
          aria-label={`${count} open ${count === 1 ? 'pull request' : 'pull requests'} this session opened`}
        />
      }
      header={
        <div className="px-1 py-1">
          <div className="flex flex-wrap items-baseline gap-2 px-2 pt-1 pb-1 max-sm:pb-2">
            <b className="text-label font-semibold">Open pull requests</b>
            <span className="text-small text-dim">{count}</span>
            <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-small whitespace-nowrap text-dim max-sm:ml-0 max-sm:basis-full">
              {reading ? <Spinner size={12} label="Reading GitHub" /> : null}
              {reading
                ? 'Reading GitHub…'
                : `${failure === null ? 'read from GitHub' : 'last read'} ${readAt}`}
            </span>
          </div>
          {failure !== null && !reading ? (
            <div
              role="alert"
              className="mt-1 flex items-start gap-2 rounded-control bg-crit-wash px-2.5 py-[9px] text-label leading-snug text-prose ring-1 ring-crit-edge ring-inset max-sm:flex-wrap"
            >
              <Icon name="warn" size={14} className="mt-0.5 flex-none text-crit" />
              <span className="min-w-0 flex-1 max-sm:basis-52">
                <b className="font-semibold text-fg">GitHub didn’t answer:</b> {failure}. These are
                the pull requests as of {readAt}; any merged or closed since still show.
              </span>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={retry}
                className={tryAgainClass}
              >
                <Icon name="retry" size={13} />
                Try again
              </button>
            </div>
          ) : null}
        </div>
      }
      items={pulls.map((pull) => ({
        label: (
          <span className={reading ? 'block opacity-55' : 'block'}>
            <SessionPullItem pull={pull} sessionId={sessionId} now={new Date(now)} />
          </span>
        ),
        onSelect: () =>
          inBackground(
            Promise.resolve(navigate(`/projects/${pull.projectId}/pulls/${pull.number}`)),
          ),
      }))}
      footer={
        <div className="flex flex-wrap items-center gap-2 px-3 py-[9px] max-sm:py-0">
          <span>Merged and closed ones leave this list.</span>
          <Link
            to={link.to}
            role="menuitem"
            tabIndex={-1}
            className="ml-auto text-label whitespace-nowrap text-acc no-underline focus:outline-2 focus:outline-offset-2 focus:outline-acc max-sm:ml-0 max-sm:flex max-sm:min-h-11 max-sm:items-center"
          >
            {link.text}
          </Link>
        </div>
      }
    />
  );
};
