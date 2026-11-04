import type { TaskEventView, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';

import { askedByName } from '../logic/askedBy';
import { sinceLabel } from '../logic/time';
import type { CardActions } from '../useCardActions';
import type { CardDrafts } from '../useCardDrafts';
import { BoardIcon } from './BoardIcon';
import type { BoardData } from './BoardContext';
import { AreaField, FormActions } from './Controls';
import { Failure } from './Failure';

/**
 * The session that put the card in Blocked is the one that asked: the last move into blocked says
 * which. A note written while it was blocked (same status on both sides) is not a move.
 */
export const askingSession = (history: ReadonlyArray<TaskEventView> | undefined): string | null =>
  [...(history ?? [])]
    .reverse()
    .find((event) => event.toStatus === 'blocked' && event.fromStatus !== 'blocked')
    ?.actorSessionId ?? null;

/**
 * A card waiting on Patrick, as the Inbox shows an author's request: what is asked, who asked, and
 * Approve or Reject. Approve answers at once; Reject opens a box for the note, which the asking
 * agent reads and which is required.
 */
export const WaitingBlock = ({
  task,
  data,
  history,
  drafts,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly history: ReadonlyArray<TaskEventView> | undefined;
  readonly drafts: CardDrafts;
  readonly actions: CardActions;
}): ReactElement => {
  // the note being written lives with the page, so it is still here when the owner returns to the card
  const note = drafts.rejection(task.id, task.statusChangedAt);
  const rejecting = note !== null;
  const [missing, setMissing] = useState(false);
  const askedBy = askedByName(task);
  const session = askingSession(history);

  const reject = async (): Promise<void> => {
    const reason = (note ?? '').trim();
    if (reason === '') {
      setMissing(true);
      return;
    }
    if (await actions.move('inProgress', { decision: 'rejected', reason }, 'answer')) {
      drafts.setRejection(task.id, task.statusChangedAt, null);
    }
  };

  return (
    <div
      role="group"
      aria-label="Waiting on you"
      className="grid gap-2 rounded-control bg-warn-soft p-3 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-warn)_50%,transparent)]"
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-[7px] text-small text-fg">
        <BoardIcon name="hand" size={14} className="text-warn" />
        <b className="text-micro font-semibold tracking-[0.06em] text-warn uppercase">
          Waiting on you · {sinceLabel(task.statusChangedAt)}
        </b>
      </div>
      <p className="m-0 text-row leading-normal text-fg">{task.blockedReason}</p>
      <small className="text-meta leading-[1.4] text-faint">
        Asked by {askedBy}
        {task.links.length > 0 ? ' · its links are under Links below' : ''}
        {session === null ? null : (
          <>
            {' · '}
            <Link to={`/sessions?id=${session}`} className="text-acc no-underline">
              Open the session
            </Link>
          </>
        )}
      </small>
      <Failure scope="answer" task={task} data={data} actions={actions} />
      {rejecting ? (
        <>
          <label className="grid gap-[5px] text-meta leading-[1.4] text-faint">
            {`Why? ${askedBy} reads this`}
            <AreaField
              rows={3}
              value={note}
              autoFocus
              onChange={(event) => {
                drafts.setRejection(task.id, task.statusChangedAt, event.target.value);
                setMissing(false);
              }}
            />
          </label>
          {missing ? (
            <span className="text-meta leading-[1.4] text-crit">
              Say what to change. A rejection with no note leaves {askedBy} guessing.
            </span>
          ) : null}
          <FormActions>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => drafts.setRejection(task.id, task.statusChangedAt, null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger-solid"
              disabled={actions.busy}
              onClick={() => void reject()}
            >
              Send rejection
            </Button>
          </FormActions>
        </>
      ) : (
        <FormActions hint={`Either way the card returns to In progress for ${askedBy}.`}>
          <Button
            size="sm"
            variant="danger"
            onClick={() => drafts.setRejection(task.id, task.statusChangedAt, '')}
          >
            Reject
          </Button>
          <Button
            size="sm"
            disabled={actions.busy}
            onClick={() => void actions.move('inProgress', { decision: 'approved' }, 'answer')}
          >
            Approve
          </Button>
        </FormActions>
      )}
    </div>
  );
};
