import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';
import { inBackground } from '@/lib/background';
import type { EditorView } from '@shared/validation/Editor';

import type { Project } from '../../library/api/types';
import { CentreNote } from '../../projects/CentreNote';
import { useEditorFrameUrl } from '../api/queries';
import type { Lane } from '../logic/lanes';
import { gaveUpState, restartTitle } from '../logic/restart';
import type { Restart } from '../logic/restart';
import type { WorktreeRow } from '../logic/worktrees';
import { worktreeOf } from '../logic/worktrees';
import type { EditorRestarts } from '../useEditorRestarts';

/*
 * Where the project's one VS Code is, or why it is not there: the iframe, or a note in its place
 * (starting, restarting after an unlock, lock or attach, failed, stopped). The iframe is keyed by
 * the launch url only, so picking a worktree never remounts it; a restart's new url does.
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
    description={`It opens here with all ${plural(rowCount, 'worktree')} as roots once its server answers, inside ${project.name}’s sandbox.`}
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

const RESTART_WORDS =
  'About 2 s. Your tabs, cursors and unsaved changes come back; terminals were closed. The strips and the chat keep working.';

/**
 * The restarting note for a removal: taking a writable root out of VS Code restarts it before the
 * folder is deleted, so no save can land after the check for unsaved work.
 */
const RemovalNote = ({ branch }: { readonly branch: string }): ReactElement => (
  <CentreNote
    mark={<Spinner size={14} label="Restarting" />}
    title={`Restarting VS Code to remove ${branch}`}
    description={RESTART_WORDS}
  />
);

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
      description={RESTART_WORDS}
    />
  );

/** Where VS Code is, or why it is not there: the frame, or a note in its place. */
export const EditorFrame = ({
  project,
  rows,
  lanes,
  view,
  failure,
  restarts,
  removing,
  onRetry,
}: {
  readonly project: Project;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly view: EditorView | undefined;
  readonly failure: unknown;
  readonly restarts: EditorRestarts;
  /** The worktree whose removal is waiting on the hub; VS Code restarting meanwhile is for it. */
  readonly removing: WorktreeRow | undefined;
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
  if (removing !== undefined && view?.state === 'starting') {
    return <RemovalNote branch={removing.worktree.branch} />;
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
