import type { TaskEventView, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { ATTENTION, stateInfo } from '@/features/org/running/runStates';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunState } from '@/features/org/running/sessionTrees';
import type { Running } from '@/features/org/running/useRunning';
import { isWaiting } from '@/lib/cards';
import { cx } from '@/lib/cx';

import { useHistory } from '../board/api/queries';
import { sessionPath } from './sections';

/**
 * The session a card is with: the one working it (it accepted the card and the card is still in
 * progress), else, for a card blocked on the owner, the session that blocked it (the actor of the
 * move into Blocked in the card's history). Null when neither is known.
 */
export const sessionOnCard = (
  task: TaskView,
  history: ReadonlyArray<TaskEventView> | undefined,
): string | null => {
  if (task.acceptedSessionId !== null) {
    return task.acceptedSessionId;
  }
  if (!isWaiting(task)) {
    return null;
  }
  const blocked = [...(history ?? [])].reverse().find((event) => event.toStatus === 'blocked');
  return blocked?.actorSessionId ?? null;
};

/**
 * What the session is doing on the card, in the state words the Running view uses: only a session
 * that needs the owner, or one whose card waits on them, is asking them something.
 */
export const wordsOf = (state: RunState, cardWaits: boolean): string => {
  if (state === 'need' || cardWaits) {
    return 'is asking you a question on this card';
  }
  if (state === 'fail') {
    return `${stateInfo.fail.label.toLowerCase()} on this card`;
  }
  if (state === 'stall') {
    return `${stateInfo.stall.label.toLowerCase()} on this card`;
  }
  return 'is working on this card';
};

/**
 * Under the open card's head: a link into the Sessions tab on the session working the card, or
 * asking the owner a question on it. Nothing when no such session is live.
 */
export const CardSessionLink = ({
  task,
  projectId,
  running,
}: {
  readonly task: TaskView;
  readonly projectId: number;
  readonly running: Running;
}): ReactElement | null => {
  const history = useHistory(isWaiting(task) ? task.id : null);
  const id = sessionOnCard(task, history.data);
  const node = id === null ? undefined : running.sessions.get(id);
  if (
    node === undefined ||
    (node.state !== 'run' && node.state !== 'wait' && !ATTENTION.has(node.state))
  ) {
    return null;
  }
  const words = wordsOf(node.state, isWaiting(task));
  const urgent = ATTENTION.has(node.state) || isWaiting(task);
  return (
    <Link
      to={sessionPath(projectId, node.id)}
      className={cx(
        'flex items-center gap-2 rounded-control border px-3 py-2 text-ui text-fg no-underline',
        urgent ? 'border-warn-hair bg-warn-wash' : 'border-acc-dash bg-acc-wash',
      )}
    >
      <SessionGlyph state={node.state} />
      <span className="min-w-0">
        {node.agentName} {words}
      </span>
      <span className={cx('ml-auto whitespace-nowrap', urgent ? 'text-warn' : 'text-acc')}>
        Open in Sessions ›
      </span>
    </Link>
  );
};
