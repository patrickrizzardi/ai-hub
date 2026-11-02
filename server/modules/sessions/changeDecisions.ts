import type { LibraryChangeDetail } from '../../../shared/validation/LibraryChange';
import { approveChange, rejectChange } from '../library/changes';
import { sendHubMessage } from './dispatch';
import { libraryDecisionMessage } from './hubMessage';

/*
 * The owner's decision on a library change request (library/changes.ts), and the hub message that
 * tells the proposing session the outcome (hubMessage.ts libraryDecisionMessage), an approval with
 * the item's id so a create's new id reaches the agent. The message goes
 * the way a wake-up or a take-back does (dispatch.ts sendHubMessage): into the session's running
 * run, else starting one, held while it is paused. It is sent after the decision is stored and
 * never waited on, so a session that cannot take it fails nothing; a session deleted since (its
 * proposerSessionId nulled) is told nothing. An approval refused (stale, a name taken, an apply
 * error) decided nothing, so it sends nothing.
 */

const tell = (userId: number, change: LibraryChangeDetail): void => {
  if (change.proposerSessionId === null || change.status === 'pending') return;
  const text = libraryDecisionMessage({
    changeId: change.id,
    kind: change.kind,
    name: change.status === 'approved' ? change.proposed.name : change.targetName,
    // set once applied: for a create, the id the new item was given
    itemId: change.status === 'approved' ? change.targetId : null,
    approved: change.status === 'approved',
    deleted: change.operation === 'delete',
    note: change.decisionNote,
  });
  sendHubMessage(userId, change.proposerSessionId, text, null).catch((error: unknown) => {
    console.error(
      `Telling session ${change.proposerSessionId} of change ${change.id} failed`,
      error,
    );
  });
};

export const approveAndTell = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  const change = await approveChange(userId, id);
  tell(userId, change);
  return change;
};

export const rejectAndTell = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  const change = await rejectChange(userId, id, body);
  tell(userId, change);
  return change;
};
