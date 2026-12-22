import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import type { MergeApproval } from '@shared/validation/Project';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';

import { shortSha } from '../../artifacts/logic/proofFrames';
import type { HeadChoice, ProofView } from '../logic/proofView';
import { PrContentPanel } from './PrContentPanel';
import { CiPanel, CoverageGrid, DriveList } from './DriveRail';
import { DrivePlayer } from './DrivePlayer';
import { PageBar } from './ProofStates';
import { VerdictStrip } from './VerdictStrip';
import { WaivedKinds } from './WaivedKinds';

const timeText = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const noDriveText = (hasTouchedPaths: boolean): string => {
  const appears =
    'A drive appears here when an agent drives the app through this PR’s paths with the browser tools and its browser closes. Each one brings its video, screenshots and the routes it visited.';
  return hasTouchedPaths ? `${appears} Until then every touched path counts as undriven.` : appears;
};

interface ProofBodyProps {
  readonly view: ProofView;
  readonly choice: HeadChoice;
  readonly projectName: string | null;
  readonly githubUrl: string | null;
  readonly merge: MergeApproval | null;
  readonly agentNameOf: (sessionId: string | null) => string | null;
}

export const ProofBody = ({
  view,
  choice,
  projectName,
  githubUrl,
  merge,
  agentNameOf,
}: ProofBodyProps): ReactElement => {
  const { projectId, prNumber } = view;
  const [pickedDriveId, setPickedDriveId] = useState<string | null>(null);
  const selected =
    view.drives.find((entry) => entry.drive.id === pickedDriveId) ?? view.drives[0] ?? null;
  const title = view.prTitle === null ? `PR #${prNumber}` : `PR #${prNumber} · ${view.prTitle}`;

  let stage: ReactElement | null = null;
  if (selected !== null) {
    stage = (
      <DrivePlayer
        key={selected.drive.id}
        entry={selected}
        agentName={agentNameOf(selected.drive.sessionId)}
        headSha={view.headSha}
      />
    );
  } else if (!view.touchesNoScreen) {
    stage = (
      <EmptyState
        title={`No drives on ${shortSha(view.headSha)} yet`}
        description={noDriveText(view.entries.length > 0)}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-region">
      <PageBar projectId={projectId} projectName={projectName}>
        <h1 className="m-0 min-w-0 truncate text-heading font-semibold">{title}</h1>
        <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
          <span className="text-label text-dim">head</span>
          <span className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-small text-fg ring-1 ring-line ring-inset">
            {shortSha(choice.older ? choice.newestHeadSha : view.headSha)}
          </span>
          {choice.older ? (
            <span className="inline-flex items-center gap-1 rounded-chip bg-warn-soft px-[7px] py-[3px] text-small text-warn ring-1 ring-warn-edge ring-inset">
              <Icon name="warn" size={11} />
              new push
            </span>
          ) : null}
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
            className="inline-flex items-center gap-1.5 rounded-control px-2.5 py-1.5 text-label whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg max-sm:min-h-11"
          >
            Open on GitHub
            <Icon name="external" size={12} />
          </a>
        )}
      </PageBar>
      {choice.older ? (
        <div
          role="status"
          className="flex items-start gap-2.5 border-b border-warn-hair bg-warn-wash px-5 py-2.5 text-ui leading-normal max-sm:px-3.5"
        >
          <Icon name="warn" size={15} className="mt-px flex-none text-warn" />
          <span>
            <b className="font-semibold">
              A newer head is stored: {shortSha(choice.newestHeadSha)}.
            </b>{' '}
            The verdict, coverage and drives below are for{' '}
            <span className="font-mono">{shortSha(view.headSha)}</span>, the older head. They are
            replaced when a drive on{' '}
            <span className="font-mono">{shortSha(choice.newestHeadSha)}</span> finishes.{' '}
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
        merge={merge}
        reasons={view.reasons}
        ci={view.ciSummary}
        coverage={view.coverage}
        touchesNoScreen={view.touchesNoScreen}
        olderHeadSha={choice.older ? shortSha(view.headSha) : null}
      />
      <WaivedKinds kinds={view.waivedKinds} />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_400px] max-lg:grid-cols-1">
        <div className="grid content-start gap-5 bg-bg px-5 py-[18px] max-sm:px-3.5">
          {view.touchesNoScreen ? <PrContentPanel view={view} /> : null}
          {stage}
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
            mapReason={view.mapReason}
          />
          <CiPanel summary={view.ciSummary} ci={view.ci} />
        </aside>
      </div>
    </div>
  );
};
