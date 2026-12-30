import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { aarItemKinds } from '../../../../shared/validation/Aar';
import { changeTargetKinds, LESSONS_PER_PLAN } from '../../../../shared/validation/Lesson';
import type { LessonView } from '../../../../shared/validation/Lesson';
import { failure, reasonField, toolText } from './contract';
import type { HubOps } from './contract';

export const RECORD_LESSON_DESCRIPTION =
  "Record one lesson from a plan's after action review: a class of problem, not one instance, with its cause, a change target and an end state that shows the change was made. The answer says whether it was stored as pending or parked. Name the review item it answers with aarItem so the owner reads it beside that item. A plan, card, session or review item you may not use is refused with it named, and nothing is stored; the lesson can't be edited or deleted afterwards.";

export const REVIEW_LESSON_DESCRIPTION =
  'Approve or archive a pending or parked lesson written by an agent you lead, meaning one your delegate lines reach (view_org shows them). Any other lesson is refused, your own and one whose writer was deleted included. Approving does not make the change. A lesson that is not pending or parked, one that does not exist, and a status left out with lessonId are refused. Leave lessonId out to list the lessons you may review; status and reason are then ignored.';

export const MARK_LESSON_APPLIED_DESCRIPTION =
  "Mark an approved lesson applied, after you changed what its change target names and checked its end state, and link the plan it was made under. A plan that is not one of the owner's is refused. Only the session the owner sent the lesson to, or one that took over from it by hand_off, may call it; any other caller is refused, and so is a lesson never sent. An applied lesson answers as applied already and changes nothing; a lesson that is neither approved nor applied is refused naming its status.";

const id = z.number().int().positive();
const text = z.string().trim().min(1).max(4000);

const recordInput = {
  class: text.describe(
    'The class of problem, such as "parallel agents with no shared schema diverge and cost fix rounds"',
  ),
  cause: text.describe('Why it happened, quoting the step of the run that shows it'),
  appliesWhen: text.describe('When the lesson applies, so it is not used where it does not fit'),
  changeTargetKind: z
    .enum(changeTargetKinds)
    .describe(
      'What to change. planQuestion: a question the planning tool asks. agent: an agent definition. tool: which hub tools an agent has or how it uses them.',
    ),
  changeTarget: text.describe('Which one, by name, and what about it changes'),
  endState: text.describe('How anyone can check the change was made'),
  cost: text.describe('What the problem cost, such as fix rounds or time').optional(),
  fromPlanId: id.describe("The plan whose review this is; any of the owner's plans (read_board)"),
  aarItem: z
    .object({
      kind: z.enum(aarItemKinds),
      number: id.describe("The item's place in its list, counting from 1"),
    })
    .optional()
    .describe(
      "The item of the plan's stored review this lesson answers: cause, sustain or improve of a troubled review, or wentRight of a clean one, numbered as read_aar_pack lists them. The plan must have its stored review (submit_aar) and that item must exist. Left out, the lesson answers no item.",
    ),
  instanceTaskId: id.optional().describe('The card it came from; one you can see on read_board'),
  instanceSessionId: z
    .uuid()
    .optional()
    .describe(
      "The session it came from, as dispatch_agent, consult_agent or wait_for_agents gave its id; one of the owner's sessions",
    ),
};

const reviewInput = {
  lessonId: id
    .optional()
    .describe('The lesson to review; ids come from this tool with lessonId left out'),
  status: z.enum(['approved', 'archived']).optional().describe('Required with lessonId'),
  reason: reasonField({
    max: 2000,
    trim: true,
    optional: true,
    describe: 'Why, kept on the lesson; archiving needs it',
  }),
};

const markAppliedInput = {
  lessonId: id.describe(
    'The lesson to mark applied: the id named by the message that sent it to you',
  ),
  planId: id.describe('The plan the change was made in (read_board)'),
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
    async ({ lessonId, planId }) => {
      try {
        const { view, alreadyApplied } = await ops.lessonMarkApplied({ id: lessonId, planId });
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
