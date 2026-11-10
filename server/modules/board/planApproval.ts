import type BoardPlan from '../../database/models/BoardPlan';
import type { Write } from './write';

/*
 * The owner's approval of a plan (migration 94). The owner approves a plan once, at the draft
 * review of its planning session (O14, S8, E8: planning/checkpoints.ts). The three planning commits
 * (rapid operational, strategic, experiment) run only after that review, so each writes its plan
 * approved (approveAtReview) and files no card for it.
 *
 * What stays is the hold on a plan that is not approved: no card of a plan that is pending or
 * rejected, or of a plan below one, moves into a working status (write.ts setStatus, holdingPlan),
 * whoever moves it, and a strategic plan that is pending takes no child plan (planning/parent.ts).
 * A plan that is not gated (approval null: every plan from before migration 94, and every plan
 * written any other way) holds nothing. Nothing in the hub puts a plan into pending or rejected,
 * and nothing answers the "Approve plan" card a plan was once held on, so the hold guards only a
 * plan whose row says so. An approved parent plan approves nothing below it: each child plan is
 * approved at its own draft review.
 */

// Writes `plan` approved: the owner approved its whole draft, and the commit that wrote it runs only
// after that. No card asks for it, so approvalTaskId stays null.
export const approveAtReview = async (write: Write, plan: BoardPlan): Promise<void> => {
  await plan.update(
    { approval: 'approved', version: plan.version + 1 },
    { transaction: write.transaction },
  );
};
