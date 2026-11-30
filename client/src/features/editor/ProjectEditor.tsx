import type { UseMutationResult } from '@tanstack/react-query';
import type { ReactElement, RefObject } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { FocusReturnContext } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { describeFailure } from '@/lib/failure';
import { inBackground } from '@/lib/background';
import type { EditorView } from '@shared/validation/Editor';
import type { WorktreePublishView, WorktreeView } from '@shared/validation/Worktree';

import type { ApiError } from '../library/api/http';
import type { Project } from '../library/api/types';
import { CentreNote } from '../projects/CentreNote';
import { shortPlace } from '../projects/ProjectRail';
import {
  useCreateOwnerWorktree,
  useEditorFrameUrl,
  useEditorView,
  usePublishStatus,
  usePushBranch,
  useStopEditor,
  useWorktreeChanges,
} from './api/queries';
import { ClosePrompt, CommitDialog, RemoveDialog } from './components/EditorDialogs';
import type { PushBranch } from './components/PublishControls';
import { GitGroup, OpenPullDialog, PushBand } from './components/PublishControls';
import { EditorDot, WorktreePicker } from './components/WorktreePicker';
import type { WorktreeRow } from './logic/worktrees';
import { agentsLine, baseOf, uncommittedLine } from './logic/worktrees';
import type { EditorWorktrees } from './useEditorWorktrees';

/*
 * A project's Editor section (docs/editor.md, ui-standards "## Editor"): VS Code in the browser on
 * one of the project's worktrees, framed from the hub's editor origin under the hub bar. The hub
 * bar picks the worktree, says its branch, how many agents are working and what it holds
 * uncommitted, and holds the git group (the owner's own worktree only: Push, Open PR… and the pull
 * request's link, components/PublishControls.tsx), Commit… and Close editor: the editor's own
 * repository access is read-only, so commits, discards and pushes go through the hub here.
 *
 * The section opens the worktree's editor while it shows (the open is idempotent), and keeps the
 * frame while another section shows, so a switch back finds VS Code as it was. It opens the owner's
 * own worktree unless another was picked on this visit; "New worktree from <base>" makes one of the
 * owner's and opens it, and the picker removes the open one when it is the owner's. Close editor
 * stops the editor, after asking what to do with any uncommitted files; Keep for later leaves it
 * running and the files flagged on the Editor tab until they are committed or discarded.
 */

/** Making a worktree of the owner's: the base it starts from (null: the default branch). */
type CreateOwn = UseMutationResult<WorktreeView, ApiError, string | null>;

/**
 * Why a worktree of the owner's was not made. A base the hub's schema refuses answers 400 with only
 * "Invalid input" as its message and the reason, naming the base, in its issues, so those are read
 * first; any other refusal's message is already the words to show.
 */
const createFailureText = (error: ApiError): string => {
  const reasons = error.issues.map((issue) => issue.message).join(' ');
  return reasons === '' ? describeFailure(error).message : reasons;
};

const IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';

/**
 * The ready editor's frame. It loads the url the ticket route answers, which signs this browser in
 * to the editor's own host once (docs/editor.md, "Signing in to an editor"); until that answers it
 * shows the starting note, and a refusal shows why with Try again.
 */
const ReadyFrame = ({
  project,
  row,
  launchUrl,
}: {
  readonly project: Project;
  readonly row: WorktreeRow;
  readonly launchUrl: string;
}): ReactElement => {
  const frameUrl = useEditorFrameUrl(project.id, row.worktree.id, launchUrl);
  if (frameUrl.data === undefined) {
    return frameUrl.error === null ? (
      <CentreNote
        mark={<Spinner size={14} label="Starting" />}
        title="Starting VS Code"
        description={`It opens here on ${row.worktree.branch} once its server answers, inside ${project.name}’s sandbox.`}
      />
    ) : (
      <CentreNote
        title="The editor did not open"
        description={describeFailure(frameUrl.error).message}
        action={<Button onClick={() => inBackground(frameUrl.refetch())}>Try again</Button>}
      />
    );
  }
  return (
    <iframe
      src={frameUrl.data}
      title={`VS Code: ${project.name}, ${row.name}`}
      sandbox={IFRAME_SANDBOX}
      allow="clipboard-read; clipboard-write"
      referrerPolicy="no-referrer"
      className="block min-h-0 w-full flex-1 border-0 bg-bg"
    />
  );
};

/** Where VS Code is, or why it is not there: the frame, or a note in its place. */
const Frame = ({
  project,
  row,
  view,
  failure,
  onRetry,
}: {
  readonly project: Project;
  readonly row: WorktreeRow;
  readonly view: EditorView | undefined;
  readonly failure: unknown;
  readonly onRetry: () => void;
}): ReactElement => {
  if (view === undefined && failure !== null) {
    return (
      <CentreNote
        title="The editor did not open"
        description={describeFailure(failure).message}
        action={<Button onClick={onRetry}>Try again</Button>}
      />
    );
  }
  if (view === undefined || view.state === 'starting') {
    return (
      <CentreNote
        mark={<Spinner size={14} label="Starting" />}
        title="Starting VS Code"
        description={`It opens here on ${row.worktree.branch} once its server answers, inside ${project.name}’s sandbox.`}
      />
    );
  }
  if (view.state === 'ready' && view.url !== null) {
    return <ReadyFrame key={view.url} project={project} row={row} launchUrl={view.url} />;
  }
  const failed = view.state === 'failed';
  return (
    <CentreNote
      title={failed ? 'VS Code did not start' : 'The editor stopped'}
      description={
        view.reason ??
        (failed ? 'The hub gave no reason.' : 'Nothing has it open now; start it again to edit.')
      }
      action={<Button onClick={onRetry}>{failed ? 'Try again' : 'Start it again'}</Button>}
    />
  );
};

/** The strip across the top: the worktree, its branch, the agents, the uncommitted files, and the two buttons. */
const HubBar = ({
  rows,
  row,
  uncommitted,
  publish,
  push,
  gitLanding,
  creating,
  onPick,
  onNew,
  onRemove,
  onCommit,
  onOpenPr,
  onClose,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly row: WorktreeRow;
  readonly uncommitted: number;
  /** The owner's branch against GitHub; null for an agent's worktree or a project with no GitHub repository, which show no git group. */
  readonly publish: WorktreePublishView | null;
  readonly push: PushBranch;
  readonly gitLanding: RefObject<HTMLSpanElement | null>;
  readonly creating: boolean;
  readonly onPick: (worktreeId: number) => void;
  readonly onNew: (base: string | null) => void;
  readonly onRemove: () => void;
  readonly onCommit: () => void;
  readonly onOpenPr: () => void;
  readonly onClose: () => void;
}): ReactElement => {
  const phoneButton = 'max-[760px]:order-5 max-[760px]:flex-1 max-[760px]:basis-0 max-[760px]:py-3';
  const commit = (
    <Button
      variant={uncommitted === 0 ? 'secondary' : 'primary'}
      className={phoneButton}
      disabled={uncommitted === 0}
      onClick={onCommit}
    >
      Commit…
    </Button>
  );
  return (
    <div className="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line-solid bg-rail px-3.5 py-2 text-ui max-[760px]:gap-x-3 max-[760px]:px-3 max-[760px]:py-2.5">
      <WorktreePicker
        rows={rows}
        open={row}
        base={baseOf(rows)}
        creating={creating}
        onPick={onPick}
        onNew={onNew}
        onRemove={onRemove}
      />
      <Tooltip content="The branch this worktree is on">
        <span
          tabIndex={0}
          className="font-mono text-label leading-normal text-dim max-[760px]:order-2"
        >
          ⎇ {row.worktree.branch}
        </span>
      </Tooltip>
      <Tooltip content="Agents each have their own worktree, so nothing one does touches another’s.">
        <span
          tabIndex={0}
          className="min-w-0 text-label leading-normal text-dim max-[760px]:order-4 max-[760px]:basis-full"
        >
          {agentsLine(rows, row)}
        </span>
      </Tooltip>
      <Tooltip
        content={
          row.mine
            ? 'Your edits stay on disk until you commit or discard them. Nothing is committed or thrown away on its own.'
            : 'Everything changed in this worktree and not yet committed, whoever made it.'
        }
      >
        <span
          tabIndex={0}
          role="status"
          className="ml-auto text-label leading-normal text-dim max-[760px]:order-3 max-[760px]:flex-1 max-[760px]:text-right"
        >
          {uncommittedLine(uncommitted)}
        </span>
      </Tooltip>
      {publish === null ? null : (
        <GitGroup
          publish={publish}
          uncommitted={uncommitted}
          push={push}
          landing={gitLanding}
          onOpenPr={onOpenPr}
        />
      )}
      {uncommitted === 0 ? (
        commit
      ) : (
        <Tooltip content="Commits these files through the hub. The editor itself cannot write to git.">
          {commit}
        </Tooltip>
      )}
      <Tooltip
        content={
          uncommitted === 0
            ? 'Close the editor and go back to the project overview'
            : 'Asks what to do with the uncommitted files before it closes'
        }
      >
        <Button variant="secondary" className={phoneButton} onClick={onClose}>
          Close editor
        </Button>
      </Tooltip>
    </div>
  );
};

/** The amber band over an agent's worktree while its agent runs. */
const RunningBand = ({ row }: { readonly row: WorktreeRow }): ReactElement => (
  <Tooltip content="You opened an agent’s worktree, usually to review or fix its work. Edits here land on its branch while it is still running.">
    <div
      role="note"
      tabIndex={0}
      className="flex flex-none items-center gap-2 border-b border-line-solid bg-warn-soft px-3.5 py-[7px] text-label leading-[1.4] text-warn max-[760px]:items-start max-[760px]:px-3"
    >
      <EditorDot dot="wait" className="max-[760px]:mt-1.5" />
      <span>
        In {row.who ?? 'its agent'}’s worktree while it is still running · your edits land on its
        branch
      </span>
    </div>
  </Tooltip>
);

/** A worktree of the owner's being made, or why it was not; nothing once it is made. */
const CreateBand = ({ create }: { readonly create: CreateOwn }): ReactElement | null => {
  if (create.isPending) {
    return (
      <div
        role="status"
        className="flex flex-none items-center gap-2 border-b border-line-solid bg-rail px-3.5 py-[7px] text-label leading-[1.4] text-dim max-[760px]:px-3"
      >
        <Spinner size={12} label="Making it" />
        <span>Making a worktree of yours from {create.variables ?? 'the default branch'}…</span>
      </div>
    );
  }
  if (!create.isError) {
    return null;
  }
  return (
    <div className="flex flex-none items-center gap-3 border-b border-line-solid bg-rail px-3.5 py-[7px] text-label leading-[1.4] max-[760px]:px-3">
      <span role="alert" className="min-w-0 flex-1 text-crit">
        Your worktree was not made: {createFailureText(create.error)}
      </span>
      <Button variant="secondary" onClick={() => create.reset()}>
        Dismiss
      </Button>
    </div>
  );
};

type Asking = null | 'close' | 'commit' | 'commitThenClose' | 'remove' | 'openPr';

/** The Editor section of one project, once it is ready and has a worktree to open. */
const OpenEditor = ({
  project,
  rows,
  row,
  visible,
  create,
  onNew,
  onPick,
  onLeave,
}: {
  readonly project: Project;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly row: WorktreeRow;
  readonly visible: boolean;
  readonly create: CreateOwn;
  readonly onNew: (base: string | null) => void;
  readonly onPick: (worktreeId: number) => void;
  readonly onLeave: () => void;
}): ReactElement => {
  const view = useEditorView(project.id, row.worktree.id, visible);
  const changes = useWorktreeChanges(row.worktree.id, visible);
  // only the owner's own worktree has a git group: agents push their own
  const publish = usePublishStatus(row.worktree.id, row.mine, visible);
  const push = usePushBranch(row.worktree.id);
  const gitLanding = useRef<HTMLSpanElement>(null);
  const stop = useStopEditor(project.id);
  const [asking, setAsking] = useState<Asking>(null);
  const files = changes.data?.files.length ?? 0;
  const published = publish.data?.github === true ? publish.data : null;
  const leave = (stopIt: boolean): void => {
    setAsking(null);
    if (stopIt) {
      stop.mutate(row.worktree.id);
    }
    onLeave();
  };
  return (
    <>
      <HubBar
        rows={rows}
        row={row}
        uncommitted={files}
        publish={published}
        push={push}
        gitLanding={gitLanding}
        creating={create.isPending}
        onPick={onPick}
        onNew={onNew}
        onRemove={() => setAsking('remove')}
        onCommit={() => setAsking('commit')}
        onOpenPr={() => setAsking('openPr')}
        onClose={() => {
          if (files === 0) {
            leave(true);
          } else {
            setAsking('close');
          }
        }}
      />
      <CreateBand create={create} />
      <PushBand push={push} />
      {row.running ? <RunningBand row={row} /> : null}
      <Frame
        project={project}
        row={row}
        view={view.data}
        failure={view.error}
        onRetry={() => inBackground(view.refetch())}
      />
      {asking === 'close' && changes.data !== undefined ? (
        <ClosePrompt
          row={row}
          changes={changes.data}
          onStay={() => setAsking(null)}
          onCommit={() => setAsking('commitThenClose')}
          onKeep={() => leave(false)}
          onDiscarded={() => leave(true)}
        />
      ) : null}
      {(asking === 'commit' || asking === 'commitThenClose') && changes.data !== undefined ? (
        <CommitDialog
          row={row}
          changes={changes.data}
          onClose={() => setAsking(asking === 'commitThenClose' ? 'close' : null)}
          onCommitted={() => {
            if (asking === 'commitThenClose') {
              leave(true);
            } else {
              setAsking(null);
            }
          }}
        />
      ) : null}
      {asking === 'openPr' && published !== null ? (
        <FocusReturnContext.Provider value={gitLanding}>
          <OpenPullDialog row={row} publish={published} onClose={() => setAsking(null)} />
        </FocusReturnContext.Provider>
      ) : null}
      {asking === 'remove' ? (
        <RemoveDialog row={row} onClose={() => setAsking(null)} onRemoved={() => setAsking(null)} />
      ) : null}
    </>
  );
};

/** The Editor section: the clone's state, no worktree yet, or the hub bar over VS Code. */
export const ProjectEditor = ({
  project,
  worktrees,
  visible,
  onPick,
  onLeave,
}: {
  readonly project: Project;
  readonly worktrees: EditorWorktrees;
  /** The section shows: the editor opens, and the changes are read again every few seconds. */
  readonly visible: boolean;
  readonly onPick: (worktreeId: number) => void;
  /** Back to the project's Overview, the editor closed or kept. */
  readonly onLeave: () => void;
}): ReactElement => {
  const create = useCreateOwnerWorktree(project.id);
  const newWorktree = (base: string | null): void => {
    create.mutate(base, { onSuccess: (row) => onPick(row.id) });
  };
  if (project.status === 'cloning') {
    return (
      <CentreNote
        mark={<Spinner size={12} label="Cloning" />}
        title={`Cloning ${shortPlace(project)}`}
        description="The editor opens here when the clone finishes."
      />
    );
  }
  if (project.status === 'failed') {
    return (
      <CentreNote
        title="The clone failed"
        description={`There is no workspace to open in the editor. ${project.failure ?? 'The hub could not copy the repository.'} Check that the URL is right and that the hub can read it, then create the project again.`}
      />
    );
  }
  const { rows, open, failure } = worktrees;
  if (failure !== null) {
    return (
      <CentreNote
        title="The worktrees could not be loaded"
        description={failure.message}
        action={<Button onClick={failure.retry}>Try again</Button>}
      />
    );
  }
  if (rows === null) {
    return (
      <CentreNote
        mark={<Spinner size={12} label="Loading" />}
        title="Loading the worktrees"
        description="The editor opens on one of them."
      />
    );
  }
  if (open === null) {
    return (
      <CentreNote
        title="No worktree to open"
        description={`Every agent works in a worktree of its own, and so do you; the editor opens one of them. ${project.name} has none right now: make one of your own from its default branch, or one appears here once an agent starts work on a branch.`}
        action={
          <>
            <Button
              aria-disabled={create.isPending}
              onClick={() => {
                if (!create.isPending) {
                  newWorktree(null);
                }
              }}
            >
              {create.isPending ? 'Making your worktree…' : 'New worktree from the default branch'}
            </Button>
            {create.isError ? (
              <span role="alert" className="basis-full text-small leading-[1.4] text-crit">
                Your worktree was not made: {createFailureText(create.error)}
              </span>
            ) : null}
          </>
        }
      />
    );
  }
  return (
    <OpenEditor
      key={open.worktree.id}
      project={project}
      rows={rows}
      row={open}
      visible={visible}
      create={create}
      onNew={newWorktree}
      onPick={onPick}
      onLeave={onLeave}
    />
  );
};
