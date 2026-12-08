import type { ReactElement } from 'react';
import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useMediaQuery } from '@/lib/useMediaQuery';
import type { EditorRoot } from '@shared/validation/Editor';

import type { Project } from '../library/api/types';
import { CentreNote } from '../projects/CentreNote';
import { shortPlace } from '../projects/ProjectRail';
import {
  useCreateOwnerWorktree,
  useEditorView,
  usePendingRemovalId,
  useStopEditor,
} from './api/queries';
import { ChannelStrips } from './components/ChannelStrips';
import { ChatDock } from './components/ChatDock';
import { RemoveDialog } from './components/EditorDialogs';
import { EditorFrame } from './components/EditorFrame';
import { HeaderActions } from './components/HeaderActions';
import { PushBand } from './components/PublishControls';
import type { Asking } from './components/PublishDialogs';
import { PublishDialogs } from './components/PublishDialogs';
import { StripBands } from './components/StripBands';
import { UnlockBanners } from './components/UnlockBanner';
import type { CreateOwn } from './components/YourWorktrees';
import { createFailureText } from './logic/createFailure';
import { assignLanes } from './logic/lanes';
import type { WorktreeRow } from './logic/worktrees';
import type { EditorWorktrees } from './useEditorWorktrees';
import { useEditorRestarts } from './useEditorRestarts';
import { useTargetGit } from './useTargetGit';
import { useWorktreeActions } from './useWorktreeActions';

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

/** The 2560 layout: tall strips, peek tabs in the dock, a 600px dock to start with. */
const WIDE_QUERY = '(min-width: 2200px)';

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
  const git = useTargetGit(target, visible);
  const gitLanding = useRef<HTMLSpanElement>(null);
  const stop = useStopEditor(project.id);
  const [asking, setAsking] = useState<Asking>(null);
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const wide = useMediaQuery(WIDE_QUERY);
  const removingId = usePendingRemovalId();
  const lanes = useMemo(() => assignLanes(rows), [rows]);
  const own = useMemo(() => rows.filter((row) => row.mine), [rows]);
  const roots = useMemo(
    () =>
      new Map<number, EditorRoot>((view.data?.roots ?? []).map((root) => [root.worktreeId, root])),
    [view.data],
  );
  const { changes, files, push, published } = git;
  const defaultBranch = target?.worktree.defaultBranch ?? rows[0]?.worktree.defaultBranch ?? null;
  const leave = (stopIt: boolean): void => {
    setAsking(null);
    if (stopIt) {
      stop.mutate();
    }
    onLeave();
  };
  const editorRunning = view.data?.state === 'starting' || view.data?.state === 'ready';
  const actions = useWorktreeActions({
    create,
    restarts,
    editorRunning,
    onPick,
    onMade: () => setWorktreesOpen(false),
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
              onCreate={actions.make}
              onRemove={actions.remove}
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
            // gave up: nothing is in progress any more, so no strip spins
            restarts={restarts.gaveUp ? [] : restarts.waiting}
            targetId={target?.worktree.id ?? null}
            tall={wide}
            onRestart={restarts.begin}
            onWorktrees={() => setWorktreesOpen(true)}
          />
          <StripBands
            rows={rows}
            lanes={lanes}
            feed={feed}
            failures={[
              { message: restarts.refusal, onDismiss: restarts.dismissRefusal },
              { message: actions.failure, onDismiss: actions.dismissFailure },
            ]}
            onOpenSessions={onOpenSessions}
          />
          <PushBand push={push} />
          {restarts.current === undefined ? (
            <UnlockBanners
              rows={rows}
              lanes={lanes}
              roots={roots}
              feed={feed}
              onLock={(worktreeId) => restarts.begin('lock', worktreeId)}
            />
          ) : null}
          <EditorFrame
            project={project}
            rows={rows}
            lanes={lanes}
            view={view.data}
            failure={view.error}
            restarts={restarts}
            removing={rows.find((row) => row.worktree.id === removingId)}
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
      <PublishDialogs
        asking={asking}
        onAsking={setAsking}
        target={target}
        changes={changes.data}
        published={published}
        gitLanding={gitLanding}
        onLeave={leave}
      />
      {actions.pending === null ? null : (
        <RemoveDialog
          row={actions.pending.row}
          loss={actions.pending.loss}
          onClose={actions.dismissPending}
          onRemoved={actions.dismissPending}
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
