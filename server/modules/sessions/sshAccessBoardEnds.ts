import { pushEndedWith } from '../hostAccess/sshAccess';
import { onPlanFinished } from '../board/plans';
import { onBoardChanges } from '../board/write';

/*
 * Tells the user's open clients that SSH access lasting until a card or plan was done or cancelled
 * has ended. The database ends it in the move itself (migration 109's triggers), so this only
 * announces it, after the board write has committed: a failure here is logged and changes nothing
 * about the access, which has ended already.
 */

const FINISHED = ['done', 'cancelled'];

const failed =
  (what: string): ((error: unknown) => void) =>
  (error: unknown) => {
    console.error(what, error);
  };

let watching = false;

// Registers both when the app is built (transport/app.ts); a second app in one process adds nothing.
export const watchSshAccessEnds = (): void => {
  if (watching) return;
  watching = true;
  onBoardChanges((userId, changes) => {
    for (const change of changes) {
      if (change.kind !== 'moved' || !FINISHED.includes(change.to)) continue;
      pushEndedWith(userId, { taskId: change.taskId }).catch(
        failed(`Announcing the SSH access that ended with card ${change.taskId} failed`),
      );
    }
  });
  onPlanFinished((userId, plan) => {
    pushEndedWith(userId, { planId: plan.id }).catch(
      failed(`Announcing the SSH access that ended with plan ${plan.id} failed`),
    );
  });
};
