import type { ReactElement, RefObject } from 'react';
import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/Button';
import { FocusReturnContext } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { describeFailure } from '@/lib/failure';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';
import type { EditorRoot, EditorView } from '@shared/validation/Editor';
import type { WorktreePublishView } from '@shared/validation/Worktree';

import { CentreNote } from '../projects/CentreNote';
import type { Project } from '../library/api/types';
import { shortPlace } from '../projects/ProjectRail';
import {
  lossOf,
  useEditorFrameUrl,
  useEditorView,
  usePublishStatus,
  usePushBranch,
  useRemoveWorktree,
  useStopEditor,
  useWorktreeChanges,
} from './api/queries';
import { ChannelStrips } from './components/ChannelStrips';
import { ChatDock } from './components/ChatDock';
import { ClosePrompt, CommitDialog, RemoveDialog } from './components/EditorDialogs';
import { EmptyLine, PausedLine } from './components/FeedLines';
import { LaneBadge } from './components/LaneBadge';
import type { PushBranch } from './components/PublishControls';
import { GitGroup, OpenPullDialog, PushBand } from './components/PublishControls';
import { UnlockBanner } from './components/UnlockBanner';
import type { CreateOwn } from './components/YourWorktrees';
import { YourWorktrees } from './components/YourWorktrees';
import { createFailureText } from './logic/createFailure';
import { assignLanes } from './logic/lanes';
import type { Lane } from './logic/lanes';
import { noChanges } from './logic/liveWork';
import { gaveUpState, restartTitle } from './logic/restart';
import type { Restart } from './logic/restart';
import type { WorktreeRow } from './logic/worktrees';
import { worktreeOf } from './logic/worktrees';
import type { EditorWorktrees } from './useEditorWorktrees';
import { useCreateOwnerWorktree } from './api/queries';
import { useEditorRestarts } from './useEditorRestarts';
import type { EditorRestarts } from './useEditorRestarts';

/*
 * A project's Editor section (docs/editor.md, ui-standards "## Editor"): the project's one VS Code
 * in the browser, with every worktree as a root, framed from the hub's editor origin under the hub
 * bar. The frame is one iframe for the project: picking a worktree changes only what Commit… and
 * Push act on, never the frame, and the frame is mounted again only for a new launch (a restart).
 * The hub bar says which of your worktrees Commit… acts on, how many files it holds uncommitted
 * and, with a GitHub remote, where its branch stands (components/PublishControls.tsx); the editor's
 * own repository access is read-only, so commits, discards and pushes go through the hub here.
 *
 * The section opens the editor while it shows (the open is idempotent) and keeps the frame while
 * another section shows, so a switch back finds VS Code as it was. Unlock, Lock and Attach restart
 * it (hooks in useEditorRestarts.ts): until it is back a note replaces the frame. Close editor stops
 * the editor, after asking what to do with any uncommitted files; Keep for later leaves it running
 * and the files flagged on the Editor tab until they are committed or discarded.
 */

const IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';

/**
 * The ready editor's frame. It loads the url the ticket route answers, which signs this browser in
 * to the editor's own host once (docs/editor.md, "Signing in to an editor"); until that answers it
 * shows the starting note, and a refusal shows why with Try again.
 */
const ReadyFrame = ({
  project,
  rowCount,
  launchUrl,
}: {
  readonly project: Project;
  readonly rowCount: number;
  readonly launchUrl: string;
}): ReactElement => {
  const frameUrl = useEditorFrameUrl(project.id, launchUrl);
  if (frameUrl.data === undefined) {
    return frameUrl.error === null ? (
      <StartingNote project={project} rowCount={rowCount} />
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
      title={`VS Code: ${project.name}`}
      sandbox={IFRAME_SANDBOX}
      allow="clipboard-read; clipboard-write"
      referrerPolicy="no-referrer"
      className="block min-h-0 w-full flex-1 border-0 bg-bg"
    />
  );
};

const StartingNote = ({
  project,
  rowCount,
}: {
  readonly project: Project;
  readonly rowCount: number;
}): ReactElement => (
  <CentreNote
    mark={<Spinner size={14} label="Starting" />}
    title="Starting VS Code"
    description={`It opens here with all ${rowCount} ${rowCount === 1 ? 'worktree' : 'worktrees'} as roots once its server answers, inside ${project.name}’s sandbox.`}
  />
);

/** What a restart's note calls the worktree: an unlock or lock by its monogram, an attach by whose it is. */
const restartSubject = (
  restart: Restart,
  rows: ReadonlyArray<WorktreeRow>,
  lanes: ReadonlyMap<number, Lane>,
): string => {
  const row = rows.find((candidate) => candidate.worktree.id === restart.worktreeId);
  if (row === undefined) {
    return 'a worktree';
  }
  return restart.kind === 'attach'
    ? worktreeOf(row)
    : (lanes.get(row.worktree.id)?.monogram ?? 'the worktree');
};

/**
 * The note that replaces VS Code while it restarts for an unlock, lock or attach: a spinner and what
 * comes back, then after 30 s without an answer that it did not, with the files safe on disk and a
 * way to start it again.
 */
const RestartNote = ({
  restart,
  subject,
  gaveUp,
  onStartAgain,
}: {
  readonly restart: Restart;
  readonly subject: string;
  readonly gaveUp: boolean;
  readonly onStartAgain: () => void;
}): ReactElement =>
  gaveUp ? (
    <CentreNote
      title="VS Code did not come back after the restart"
      description={`Its server did not answer within 30 s. ${gaveUpState(restart.kind, subject)}`}
      action={
        <Button variant="secondary" onClick={onStartAgain}>
          Start VS Code again
        </Button>
      }
    />
  ) : (
    <CentreNote
      mark={<Spinner size={14} label="Restarting" />}
      title={restartTitle(restart.kind, subject)}
      description="About 2 s. Your tabs, cursors and unsaved changes come back; terminals were closed. The strips and the chat keep working."
    />
  );

/** Where VS Code is, or why it is not there: the frame, or a note in its place. */
const Frame = ({
  project,
  rows,
  lanes,
  view,
  failure,
  restarts,
  onRetry,
}: {
  readonly project: Project;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly view: EditorView | undefined;
  readonly failure: unknown;
  readonly restarts: EditorRestarts;
  readonly onRetry: () => void;
}): ReactElement => {
  if (restarts.current !== undefined) {
    return (
      <RestartNote
        restart={restarts.current}
        subject={restartSubject(restarts.current, rows, lanes)}
        gaveUp={restarts.gaveUp}
        onStartAgain={() => restarts.startAgain(onRetry)}
      />
    );
  }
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
    return <StartingNote project={project} rowCount={rows.length} />;
  }
  if (view.state === 'ready' && view.url !== null) {
    // keyed by the launch, not by the worktree: only a restart (a new url) loads the frame again
    return (
      <ReadyFrame key={view.url} project={project} rowCount={rows.length} launchUrl={view.url} />
    );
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

/** What the Editor's one-row header holds at its end: where Commit… acts, its status, Commit…, git and Close editor. */
const HeaderActions = ({
  own,
  target,
  targetLane,
  uncommitted,
  publish,
  push,
  gitLanding,
  create,
  defaultBranch,
  worktreesOpen,
  onWorktreesOpenChange,
  onPick,
  onCreate,
  onRemove,
  onCommit,
  onOpenPr,
  onClose,
}: {
  readonly own: ReadonlyArray<WorktreeRow>;
  readonly target: WorktreeRow | null;
  readonly targetLane: Lane | undefined;
  readonly uncommitted: number;
  /** The target's branch against GitHub; null for a project with no GitHub repository. */
  readonly publish: WorktreePublishView | null;
  readonly push: PushBranch;
  readonly gitLanding: RefObject<HTMLSpanElement | null>;
  readonly create: CreateOwn;
  readonly defaultBranch: string | null;
  readonly worktreesOpen: boolean;
  readonly onWorktreesOpenChange: (open: boolean) => void;
  readonly onPick: (worktreeId: number) => void;
  readonly onCreate: (base: string | null) => void;
  readonly onRemove: (row: WorktreeRow) => void;
  readonly onCommit: () => void;
  readonly onOpenPr: () => void;
  readonly onClose: () => void;
}): ReactElement => {
  const commit = (
    <Button
      variant="secondary"
      size="sm"
      disabled={target === null || uncommitted === 0}
      onClick={onCommit}
    >
      Commit…
    </Button>
  );
  return (
    <>
      <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong" />
      <span className="flex-none text-small text-dim">Commit to</span>
      <YourWorktrees
        own={own}
        pickedId={target?.worktree.id ?? null}
        defaultBranch={defaultBranch}
        create={create}
        open={worktreesOpen}
        onOpenChange={onWorktreesOpenChange}
        onPick={onPick}
        onCreate={onCreate}
        onRemove={onRemove}
      >
        <Button
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={worktreesOpen}
          aria-label={
            target === null
              ? 'Commit to: none of your worktrees'
              : `Commit to ${target.worktree.branch}`
          }
          onClick={() => onWorktreesOpenChange(!worktreesOpen)}
          className="max-w-[260px] min-w-0 gap-2"
        >
          {targetLane === undefined ? null : <LaneBadge lane={targetLane} />}
          <span className="min-w-0 truncate font-mono">
            {target?.worktree.branch ?? 'no worktree'}
          </span>
          <span aria-hidden="true" className="text-dim">
            ▾
          </span>
        </Button>
      </YourWorktrees>
      {target === null ? null : uncommitted === 0 ? (
        <GitGroup
          publish={publish}
          uncommitted={uncommitted}
          push={push}
          landing={gitLanding}
          commit={commit}
          onOpenPr={onOpenPr}
        />
      ) : (
        <GitGroup
          publish={publish}
          uncommitted={uncommitted}
          push={push}
          landing={gitLanding}
          commit={
            <Tooltip content="Commits these files through the hub. The editor itself cannot write to git.">
              {commit}
            </Tooltip>
          }
          onOpenPr={onOpenPr}
        />
      )}
      <Tooltip
        content={
          uncommitted === 0
            ? 'Close the editor and go back to the project overview'
            : 'Asks what to do with the uncommitted files before it closes'
        }
      >
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close editor
        </Button>
      </Tooltip>
    </>
  );
};

/** A dismissible red line under the strips: a refusal of something the owner asked for. */
const FailureBand = ({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div className="flex flex-none items-center gap-3 border-b border-line-solid bg-rail px-3.5 py-[7px] text-label leading-[1.4] max-[760px]:px-3">
    <span role="alert" className="min-w-0 flex-1 text-crit">
      <span aria-hidden="true">✕ </span>
      {message}
    </span>
    <Button variant="secondary" size="sm" onClick={onDismiss}>
      Dismiss
    </Button>
  </div>
);

/** The 2560 layout: tall strips, peek tabs in the dock, a 600px dock to start with. */
const WIDE_QUERY = '(min-width: 2200px)';

type Asking = null | 'close' | 'commit' | 'commitThenClose' | 'openPr';

/** The Editor section of one project, once it is ready and has a worktree. */
const OpenEditor = ({
  project,
  worktrees,
  rows,
  visible,
  actionsSlot,
  create,
  onPick,
  onOpenSessions,
  onLeave,
}: {
  readonly project: Project;
  readonly worktrees: EditorWorktrees;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly visible: boolean;
  /** The header's slot for the section's buttons; null while the header is not the one-row one. */
  readonly actionsSlot: HTMLElement | null;
  readonly create: CreateOwn;
  readonly onPick: (worktreeId: number) => void;
  readonly onOpenSessions: () => void;
  readonly onLeave: () => void;
}): ReactElement => {
  const { target, feed } = worktrees;
  const view = useEditorView(project.id, visible);
  const restarts = useEditorRestarts(project.id, view.data?.state);
  // the same read the Editor tab's count makes (useEditorWorktrees re-reads it when the live feed
  // says the target's files changed), so this one needs no trigger of its own
  const changes = useWorktreeChanges(target?.worktree.id ?? null, undefined);
  // only the owner's own worktrees have a git group: agents push their own
  const publish = usePublishStatus(target?.worktree.id ?? 0, target !== null, visible);
  const push = usePushBranch(target?.worktree.id ?? 0);
  const removal = useRemoveWorktree();
  const gitLanding = useRef<HTMLSpanElement>(null);
  const stop = useStopEditor(project.id);
  const [asking, setAsking] = useState<Asking>(null);
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const [removing, setRemoving] = useState<{
    readonly row: WorktreeRow;
    readonly loss: { readonly token: string; readonly lost: string };
  } | null>(null);
  const [removeFailure, setRemoveFailure] = useState<string | null>(null);
  const wide = useMediaQuery(WIDE_QUERY);
  const lanes = useMemo(() => assignLanes(rows), [rows]);
  const own = useMemo(() => rows.filter((row) => row.mine), [rows]);
  const roots = useMemo(
    () =>
      new Map<number, EditorRoot>((view.data?.roots ?? []).map((root) => [root.worktreeId, root])),
    [view.data],
  );
  const files = changes.data?.files.length ?? 0;
  const published = publish.data?.github === true ? publish.data : null;
  const defaultBranch = target?.worktree.defaultBranch ?? rows[0]?.worktree.defaultBranch ?? null;
  const leave = (stopIt: boolean): void => {
    setAsking(null);
    if (stopIt) {
      stop.mutate();
    }
    onLeave();
  };
  const editorRunning = view.data?.state === 'starting' || view.data?.state === 'ready';
  const makeWorktree = (base: string | null): void => {
    create.mutate(base, {
      onSuccess: (row) => {
        onPick(row.id);
        setWorktreesOpen(false);
        // the editor started before it existed, so it is added by a restart (the hub pushes no attach)
        if (editorRunning) {
          restarts.begin('attach', row.id);
        }
      },
    });
  };
  const removeWorktree = (row: WorktreeRow): void => {
    setRemoveFailure(null);
    removal.mutate(
      { worktreeId: row.worktree.id, lossToken: null },
      {
        onError: (error) => {
          const loss = lossOf(error);
          if (loss === null) {
            setRemoveFailure(`Your worktree was not removed: ${describeFailure(error).message}`);
          } else {
            setRemoving({ row, loss });
          }
        },
      },
    );
  };
  const unlocked = rows.filter((row) => {
    const root = roots.get(row.worktree.id);
    return !row.mine && root?.attached === true && root.access === 'rw';
  });
  return (
    <>
      {actionsSlot === null
        ? null
        : createPortal(
            <HeaderActions
              own={own}
              target={target}
              targetLane={target === null ? undefined : lanes.get(target.worktree.id)}
              uncommitted={files}
              publish={published}
              push={push}
              gitLanding={gitLanding}
              create={create}
              defaultBranch={defaultBranch}
              worktreesOpen={worktreesOpen}
              onWorktreesOpenChange={setWorktreesOpen}
              onPick={onPick}
              onCreate={makeWorktree}
              onRemove={removeWorktree}
              onCommit={() => setAsking('commit')}
              onOpenPr={() => setAsking('openPr')}
              onClose={() => {
                if (files === 0) {
                  leave(true);
                } else {
                  setAsking('close');
                }
              }}
            />,
            actionsSlot,
          )}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <ChannelStrips
            rows={rows}
            lanes={lanes}
            feed={feed}
            roots={roots}
            restarts={restarts.waiting}
            targetId={target?.worktree.id ?? null}
            tall={wide}
            onRestart={restarts.begin}
            onWorktrees={() => setWorktreesOpen(true)}
          />
          {feed.status === 'paused' ? <PausedLine feed={feed} /> : null}
          {feed.status === 'live' && feed.data !== null && noChanges(feed.data) ? (
            <EmptyLine rows={rows} lanes={lanes} data={feed.data} onOpenSessions={onOpenSessions} />
          ) : null}
          {restarts.refusal === null ? null : (
            <FailureBand message={restarts.refusal} onDismiss={restarts.dismissRefusal} />
          )}
          {removeFailure === null ? null : (
            <FailureBand message={removeFailure} onDismiss={() => setRemoveFailure(null)} />
          )}
          <PushBand push={push} />
          {unlocked.map((row) => {
            const lane = lanes.get(row.worktree.id);
            return lane === undefined ? null : (
              <UnlockBanner
                key={row.worktree.id}
                row={row}
                lane={lane}
                presence={feed.data?.presence ?? []}
                paused={feed.status !== 'live'}
                onLock={() => restarts.begin('lock', row.worktree.id)}
              />
            );
          })}
          <Frame
            project={project}
            rows={rows}
            lanes={lanes}
            view={view.data}
            failure={view.error}
            restarts={restarts}
            onRetry={() => inBackground(view.refetch())}
          />
        </div>
        <ChatDock
          projectId={project.id}
          rows={rows}
          lanes={lanes}
          wide={wide}
          onOpenSessions={onOpenSessions}
        />
      </div>
      {asking === 'close' && target !== null && changes.data !== undefined ? (
        <ClosePrompt
          row={target}
          changes={changes.data}
          onStay={() => setAsking(null)}
          onCommit={() => setAsking('commitThenClose')}
          onKeep={() => leave(false)}
          onDiscarded={() => leave(true)}
        />
      ) : null}
      {(asking === 'commit' || asking === 'commitThenClose') &&
      target !== null &&
      changes.data !== undefined ? (
        <CommitDialog
          row={target}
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
      {asking === 'openPr' && target !== null && published !== null ? (
        <FocusReturnContext.Provider value={gitLanding}>
          <OpenPullDialog row={target} publish={published} onClose={() => setAsking(null)} />
        </FocusReturnContext.Provider>
      ) : null}
      {removing === null ? null : (
        <RemoveDialog
          row={removing.row}
          loss={removing.loss}
          onClose={() => setRemoving(null)}
          onRemoved={() => setRemoving(null)}
        />
      )}
    </>
  );
};

/** The Editor section: the clone's state, no worktree yet, or the hub bar over VS Code. */
export const ProjectEditor = ({
  project,
  worktrees,
  visible,
  phone,
  actionsSlot,
  onOpenSessions,
  onPick,
  onLeave,
}: {
  readonly project: Project;
  readonly worktrees: EditorWorktrees;
  /** The section shows: the editor opens and the live work feed is followed. */
  readonly visible: boolean;
  /** Phone width: the section is only a note to open it on a desktop. */
  readonly phone: boolean;
  /** The one-row header's slot for the section's buttons; null while that header is not showing. */
  readonly actionsSlot: HTMLElement | null;
  /** To the project's Sessions tab. */
  readonly onOpenSessions: () => void;
  readonly onPick: (worktreeId: number) => void;
  /** Back to the project's Overview, the editor closed or kept. */
  readonly onLeave: () => void;
}): ReactElement => {
  const create = useCreateOwnerWorktree(project.id);
  if (phone) {
    return (
      <CentreNote
        title="Open the Editor on a desktop"
        description="VS Code and the live view of every worktree need more room than a phone has. Open this project on a desktop to use the Editor."
      />
    );
  }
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
  const { rows, failure } = worktrees;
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
        description="The editor opens with all of them."
      />
    );
  }
  if (rows.length === 0) {
    return (
      <CentreNote
        title="No worktree to open"
        description={`Every agent works in a worktree of its own, and so do you; the editor opens all of them. ${project.name} has none right now: make one of your own from its default branch, or one appears here once an agent starts work on a branch.`}
        action={
          <>
            <Button
              aria-disabled={create.isPending}
              onClick={() => {
                if (!create.isPending) {
                  create.mutate(null, { onSuccess: (row) => onPick(row.id) });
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
      project={project}
      worktrees={worktrees}
      rows={rows}
      visible={visible}
      actionsSlot={actionsSlot}
      create={create}
      onPick={onPick}
      onOpenSessions={onOpenSessions}
      onLeave={onLeave}
    />
  );
};
