import type { ReactElement } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import { shortSha } from '../artifacts/logic/proofFrames';
import { useAgents, useProjects } from '../library/api/queries';
import { useAllSessions } from '../sessions/api/queries';
import { useComputeDoorVerdict, useStoredDoorVerdicts } from './api/queries';
import { DriveList, CiPanel, CoverageGrid } from './components/DriveRail';
import { DrivePlayer } from './components/DrivePlayer';
import { VerdictStrip } from './components/VerdictStrip';
import { chooseHead, proofViewOf } from './logic/proofView';

const timeText = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const positive = (text: string | undefined): number | null => {
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
};

const PageBar = ({
  projectId,
  projectName,
  children,
}: {
  readonly projectId: number | null;
  readonly projectName: string | null;
  readonly children?: ReactElement | null;
}): ReactElement => (
  <div className="flex min-h-14 flex-none flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-solid bg-rail py-2 pr-5 pl-3 max-sm:pr-3">
    <Link
      to={projectId === null ? '/projects' : `/projects/${projectId}/git`}
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg"
    >
      <Icon name="left" size={14} />
      {projectName === null ? 'Projects' : `${projectName} · Git`}
    </Link>
    <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-sm:hidden" />
    {children}
  </div>
);

export const PrProofPage = (): ReactElement => {
  const params = useParams();
  const [search] = useSearchParams();
  const projectId = positive(params['projectId']);
  const prNumber = positive(params['number']);
  const projects = useProjects();
  const agents = useAgents();
  const sessions = useAllSessions();
  const project = projects.data?.find((row) => row.id === projectId);
  const stored = useStoredDoorVerdicts(
    projectId ?? 0,
    prNumber ?? 0,
    projectId !== null && prNumber !== null,
  );
  const compute = useComputeDoorVerdict(projectId ?? 0, prNumber ?? 0);
  const asked = useRef(false);
  const [pickedDriveId, setPickedDriveId] = useState<string | null>(null);

  useEffect(() => {
    if (stored.isSuccess && stored.data.length === 0 && !asked.current) {
      asked.current = true;
      compute.mutate();
    }
  }, [stored.isSuccess, stored.data, compute]);

  const choice = useMemo(
    () => (stored.data === undefined ? null : chooseHead(stored.data, search.get('head'))),
    [stored.data, search],
  );
  const view = useMemo(() => (choice === null ? null : proofViewOf(choice.shown)), [choice]);

  const agentNameOf = (sessionId: string | null): string | null => {
    const session = sessions.data?.find((row) => row.id === sessionId);
    return session === undefined
      ? null
      : (agents.data?.find((agent) => agent.id === session.agentId)?.name ?? null);
  };

  if (projectId === null || prNumber === null) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <PageBar projectId={null} projectName={null} />
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} />}
          title="This address names no pull request"
          description="A PR proof opens at /projects/<project id>/pulls/<PR number>."
        />
      </div>
    );
  }

  const title = `PR #${prNumber}${view?.prTitle == null ? '' : ` · ${view.prTitle}`}`;
  const githubUrl = project?.githubUrl ?? null;

  const failure = stored.isError ? stored.error : compute.isError ? compute.error : null;
  if (failure !== null && view === null) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <PageBar projectId={projectId} projectName={project?.name ?? null}>
          <h1 className="m-0 text-heading font-semibold">PR #{prNumber}</h1>
        </PageBar>
        <div
          role="alert"
          className="m-auto grid max-w-[420px] justify-items-center gap-2 px-6 py-16 text-center"
        >
          <span className="flex items-center gap-2 text-ui font-medium text-fg">
            <Icon name="crossCircle" size={15} className="text-crit" />
            The proof of PR #{prNumber} didn’t load
          </span>
          <span className="text-label leading-normal text-dim">
            The hub answered {failure.status}: {failure.message} No drive or recording is lost.
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (stored.isError) {
                void stored.refetch();
              } else {
                compute.mutate();
              }
            }}
          >
            <Icon name="retry" size={13} />
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (view === null || choice === null) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <PageBar projectId={projectId} projectName={project?.name ?? null}>
          <h1 className="m-0 text-heading font-semibold">PR #{prNumber}</h1>
        </PageBar>
        <div aria-hidden="true" className="grid grid-cols-3 gap-3.5 p-5 max-sm:grid-cols-1">
          {[0, 1, 2].map((index) => (
            <div key={index} className="h-[70px] animate-pulse-dot rounded-control bg-surface" />
          ))}
        </div>
        <div
          role="status"
          className="flex items-center justify-center gap-2 py-10 text-ui text-dim"
        >
          <Spinner size={13} label="Loading the proof" />
          Loading the proof of PR #{prNumber}…
        </div>
      </div>
    );
  }

  const selected =
    view.drives.find((entry) => entry.drive.id === pickedDriveId) ?? view.drives[0] ?? null;
  const mapNote = null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-region">
      <PageBar projectId={projectId} projectName={project?.name ?? null}>
        <>
          <h1 className="m-0 min-w-0 truncate text-heading font-semibold">{title}</h1>
          <span className="text-label text-dim">head</span>
          <span className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-small text-fg ring-1 ring-line ring-inset">
            {shortSha(view.headSha)}
          </span>
          <span className="text-small whitespace-nowrap text-dim">
            verdict computed {timeText(view.computedAt)}
          </span>
          <span className="flex-1" />
          {githubUrl === null ? null : (
            <a
              href={`${githubUrl}/pull/${prNumber}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-control px-2.5 py-1.5 text-label whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg"
            >
              Open on GitHub
              <Icon name="external" size={12} />
            </a>
          )}
        </>
      </PageBar>
      {choice.older ? (
        <div
          role="status"
          className="flex items-start gap-2.5 border-b border-warn-hair bg-warn-wash px-5 py-2.5 text-ui max-sm:px-3.5"
        >
          <Icon name="warn" size={15} className="mt-px flex-none text-warn" />
          <span>
            <b className="font-semibold">
              A newer head is stored: {shortSha(choice.newestHeadSha)}.
            </b>{' '}
            The verdict, coverage and drives below are for{' '}
            <span className="font-mono">{shortSha(view.headSha)}</span>, the older head.{' '}
            <Link
              to={`/projects/${projectId}/pulls/${prNumber}`}
              className="text-acc underline decoration-acc-dash underline-offset-[3px]"
            >
              Show the newest head
            </Link>
          </span>
        </div>
      ) : null}
      <VerdictStrip
        verdict={view.verdict}
        reasons={view.reasons}
        ci={view.ciSummary}
        coverage={view.coverage}
        olderHeadSha={choice.older ? shortSha(view.headSha) : null}
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_400px] max-lg:grid-cols-1">
        <div className="bg-bg px-5 py-[18px] max-sm:px-3.5">
          {selected === null ? (
            <EmptyState
              title={`No drives on ${shortSha(view.headSha)} yet`}
              description="A drive appears here when an agent drives the app through this PR’s paths with the browser tools and its browser closes. Each one brings its video, screenshots and the routes it visited. Until then every touched path counts as undriven."
            />
          ) : (
            <DrivePlayer
              key={selected.drive.id}
              entry={selected}
              agentName={agentNameOf(selected.drive.sessionId)}
              headSha={view.headSha}
            />
          )}
        </div>
        <aside
          aria-label="Drives, coverage and CI"
          className="border-l border-line-solid bg-rail max-lg:border-t max-lg:border-l-0"
        >
          {view.drives.length === 0 ? null : (
            <DriveList
              drives={view.drives}
              agentNameOf={agentNameOf}
              selectedId={selected?.drive.id ?? null}
              onSelect={setPickedDriveId}
              headLabel={shortSha(view.headSha)}
            />
          )}
          <CoverageGrid
            entries={view.entries}
            drives={view.drives}
            coverage={view.coverage}
            mapNote={mapNote}
          />
          <CiPanel summary={view.ciSummary} ci={view.ci} />
        </aside>
      </div>
    </div>
  );
};
