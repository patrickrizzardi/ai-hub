import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { changeTargetKinds, LESSONS_PER_PLAN } from '../../../../shared/validation/Lesson';
import type { LessonView } from '../../../../shared/validation/Lesson';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * record_lesson, review_lesson and mark_lesson_applied: an agent's lessons from a plan's after
 * action review (board/lessons.ts). record_lesson writes one lesson as the caller's agent;
 * review_lesson lets a lead approve or archive the lessons its reports wrote, and lists them when no
 * lesson is named; mark_lesson_applied lets the agent the owner sent an approved lesson to mark it
 * applied.
 * Granted by attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const RECORD_LESSON_DESCRIPTION = `Record one lesson from a plan's after action review. It is stored as pending and changes nothing until a lead of yours approves it (review_lesson) and, once the owner has sent it to an agent, that agent (or the owner) marks it applied with mark_lesson_applied when its change is made. A lesson is a class of problem, not one instance: "parallel agents with no shared schema diverge and cost fix rounds", never "an agent forgot a type". It needs a change target, the planning question, rule, runbook, agent definition, tool or check to change, and an end state that shows the change was made; without a change target it is not a lesson, and a one-off slip belongs on a card instead. A tool change here is about which hub tools an agent has or how it uses them; a change to the hub's own code (a missing tool or feature, a bug, a wrong tool description) is not a lesson: file it with suggest_hub_change. Zero lessons is fine: when the run went as planned or its own tests caught what went wrong, record none and say why in one line. ${LESSONS_PER_PLAN} lessons per plan is the default: the next ones recorded on the same fromPlanId are stored as parked, and the answer says so. Answers at once with the lesson's id and status. A lesson cannot be edited or deleted once recorded.`;

export const REVIEW_LESSON_DESCRIPTION =
  "Approve or archive a pending or parked lesson written by an agent you lead, meaning one your delegate lines reach (view_org shows them). Any other lesson is refused, including your own and one whose writer was deleted. Archiving needs a reason, which stays on the lesson: an archived lesson is never deleted and the owner can still read and restore it. Approving does not make the change: the agent the owner sends the approved lesson to marks it applied (mark_lesson_applied) once its change target is changed and its end state checked, or the owner does. Leave lessonId out to list the pending and parked lessons you may review, with their ids. Answers at once with the lesson's new status.";

export const MARK_LESSON_APPLIED_DESCRIPTION =
  "Mark an approved lesson applied, after you changed what the lesson names (its change target) and checked its end state. Only the session the owner sent the lesson to, or a session that took over from it by hand_off, may call it; any other caller is refused, and so is a lesson that was never sent (the owner sends it first, or marks it applied himself) or whose session is deleted. Only an approved lesson moves to applied: a lesson that is already applied answers as already applied and changes nothing; a lesson in any other status (pending, parked, archived) is refused naming it. The lesson records that your agent marked it applied and keeps who approved it. Answers at once with the lesson's id and status. It cannot undo the move or edit the lesson; the owner reads the result on the Lessons page.";

const id = z.number().int().positive();
const text = (what: string): z.ZodString => z.string().describe(`${what}; 1 to 4000 characters`);

const recordInput = {
  class: text(
    'The class of problem, stated so it fits other runs, such as "parallel agents with no shared schema diverge and cost fix rounds"',
  ),
  cause: text('Why it happened, quoting the step of the run that shows it'),
  appliesWhen: text(
    'The conditions under which the lesson applies, so it is not used where it does not fit',
  ),
  changeTargetKind: z
    .enum(changeTargetKinds)
    .describe(
      "What to change: planQuestion (a question the planning tool asks), rule, runbook, agent (an agent definition), tool (which tools an agent has or how it uses them, not a change to a hub tool's code: that is suggest_hub_change), or check",
    ),
  changeTarget: text('Which one, by name, and what about it changes'),
  endState: text('How anyone can check the change was made'),
  cost: text('What the problem cost, such as fix rounds or time').optional(),
  fromPlanId: id.describe(
    "The plan whose review this is; any of the owner's plans (read_board lists them with their ids)",
  ),
  instanceTaskId: id
    .optional()
    .describe('The card the lesson came from; one you can see on read_board'),
  instanceSessionId: z
    .string()
    .optional()
    .describe("The session the lesson came from, by its id; one of the owner's sessions"),
};

const reviewInput = {
  lessonId: id
    .optional()
    .describe('The lesson to review. Leave it out to list the lessons you may review'),
  status: z
    .enum(['approved', 'archived'])
    .optional()
    .describe('approved, or archived (needs reason). Required with lessonId'),
  reason: z
    .string()
    .optional()
    .describe('Why; required to archive, kept on the lesson; 1 to 2000 characters'),
};

const markAppliedInput = {
  lessonId: id.describe('The lesson to mark applied: the id the message that sent it to you names'),
};

const lessonLine = (lesson: LessonView): string =>
  `- Lesson ${lesson.id} (${lesson.status}, plan ${lesson.fromPlanId}, writer agentId ${lesson.writtenByAgentId ?? 'deleted'}): ${lesson.class}. Change ${lesson.changeTargetKind} "${lesson.changeTarget}"; end state: ${lesson.endState}`;

export const recordLessonTool = (ops: HubOps): ReturnType<typeof tool<typeof recordInput>> =>
  tool('record_lesson', RECORD_LESSON_DESCRIPTION, recordInput, async (input) => {
    try {
      const lesson = await ops.lessonRecord(input);
      return toolText(
        lesson.status === 'parked'
          ? `Lesson ${lesson.id} recorded as parked: plan ${lesson.fromPlanId} already had ${LESSONS_PER_PLAN} lessons. It stays readable, and a lead or the owner may still approve it.`
          : `Lesson ${lesson.id} recorded as pending, waiting for a lead's review.`,
      );
    } catch (error) {
      return failure('Lesson refused', error);
    }
  });

export const reviewLessonTool = (ops: HubOps): ReturnType<typeof tool<typeof reviewInput>> =>
  tool(
    'review_lesson',
    REVIEW_LESSON_DESCRIPTION,
    reviewInput,
    async ({ lessonId, status, reason }) => {
      try {
        if (lessonId === undefined) {
          const lessons = await ops.lessonsReviewable();
          return toolText(
            lessons.length === 0
              ? 'No pending or parked lessons from the agents you lead.'
              : ['Lessons you may review:', ...lessons.map(lessonLine)].join('\n'),
          );
        }
        if (status === undefined) {
          return toolText('Review refused: name a status, approved or archived', true);
        }
        const lesson = await ops.lessonReview({ id: lessonId, status, reason });
        return toolText(`Lesson ${lesson.id} is now ${lesson.status}.`);
      } catch (error) {
        return failure('Review refused', error);
      }
    },
  );

export const markLessonAppliedTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof markAppliedInput>> =>
  tool(
    'mark_lesson_applied',
    MARK_LESSON_APPLIED_DESCRIPTION,
    markAppliedInput,
    async ({ lessonId }) => {
      try {
        const { view, alreadyApplied } = await ops.lessonMarkApplied({ id: lessonId });
        return toolText(
          alreadyApplied
            ? `Lesson ${view.id} is applied already; nothing changed.`
            : `Lesson ${view.id} is now ${view.status}.`,
        );
      } catch (error) {
        return failure('Mark applied refused', error);
      }
    },
  );
