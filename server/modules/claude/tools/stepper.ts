import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  STEP_BODY_MAX,
  STEP_OPTIONS_MAX,
  STEP_OPTIONS_MIN,
  STEP_OPTION_MAX,
  STEP_QUESTION_MAX,
  STEP_REASON_MAX,
  STEP_TITLE_MAX,
  WALKTHROUGH_STEPS_MAX,
} from '../../../../shared/validation/Walkthrough';
import { OWNER_READS } from '../../../../shared/ownerText';
import { failure, reasonField, toolText } from './contract';
import type { HubOps } from './contract';
import { stepperActions } from './stepperOps';

const STEPPER_DESCRIPTION = [
  `Leads the owner through a walkthrough in this session's chat, one step at a time; it changes only that walkthrough. The owner sees one step with Done, Skip, Back and Stuck. Each press reaches you as the owner's message, starting "The owner pressed", "The owner skipped", "The owner answered" or "The owner is stuck", and wakes you when you are idle. The call answers at once and never waits for the owner. Refused in any session the owner did not start.`,
  `Actions:
- start: title and steps (1 to ${WALKTHROUGH_STEPS_MAX}); step 1 shows. A second start ends your live walkthrough, with "replaced" as its reason.
- add: steps, reason, and after (a key; left out, they go at the end). The new steps keep their order. An added step is lettered (4a) so numbers the owner saw never shift. Added before the step the owner is on, the first becomes the one showing, marked new with your reason.
- edit: key, changes and reason. Only a step not yet done or skipped. The owner sees what changed. An edit clears Stuck on that step.
- remove: key and reason. Not the step the owner is on (show another first), and not a step an option leads to. It stays listed, struck through.
- show: key of a step not yet reached; it becomes the one showing. Use it when nothing shows: after a press on a step with nextOpen true, or an Other answer.
- end: reason, required while steps are still open. The owner cannot end a walkthrough: the last press finishes it, and end closes one you decide is over.
- read: returns the walkthrough and each step's state. Use it after a hand-off.`,
  `A step has title, body, nextOpen and question. The body is what the owner does. nextOpen true means you decide what follows the step, so a press on it waits for your show; left out, a press shows the next step at once, and you hear of it after. A question is a choice the owner answers in place of Done: text and 2 to ${STEP_OPTIONS_MAX} distinct options, each with a label and optionally goTo, the key of the step that answer leads to (left out, the next step). The hub adds Other with a box for the owner's own words, which also waits for you; an option named Other is refused.`,
  `Pressing Back means the owner wants to redo the step before. A walkthrough moves to your successor when you hand off. One walkthrough is live per session.`,
].join('\n\n');

const optionSchema = z.object({
  label: z.string().min(1).max(STEP_OPTION_MAX),
  goTo: z.string().optional(),
});

const questionSchema = z.object({
  text: z.string().min(1).max(STEP_QUESTION_MAX),
  options: z.array(optionSchema).min(STEP_OPTIONS_MIN).max(STEP_OPTIONS_MAX),
});

const stepSchema = z.object({
  title: z.string().min(1).max(STEP_TITLE_MAX),
  body: z.string().max(STEP_BODY_MAX).describe(OWNER_READS),
  nextOpen: z.boolean().optional(),
  question: questionSchema.optional(),
});

const changesSchema = z.object({
  title: z.string().min(1).max(STEP_TITLE_MAX).optional(),
  body: z.string().max(STEP_BODY_MAX).optional(),
  nextOpen: z.boolean().optional(),
  question: questionSchema.nullable().optional().describe("null removes the step's question"),
});

const inputSchema = {
  action: z.enum(stepperActions),
  title: z
    .string()
    .min(1)
    .max(STEP_TITLE_MAX)
    .optional()
    .describe("start: the walkthrough's title"),
  steps: z
    .array(stepSchema)
    .max(WALKTHROUGH_STEPS_MAX)
    .optional()
    .describe('start: the steps, in order. add: the steps to add'),
  after: z.string().optional().describe('add: the step to insert after'),
  key: z.string().optional().describe('edit, remove, show: the step, such as "4" or "4a"'),
  changes: changesSchema.optional().describe('edit: the fields to change'),
  reason: reasonField({
    max: STEP_REASON_MAX,
    optional: true,
    describe: `add, edit, remove, end: shown to the owner with the change. ${OWNER_READS}`,
  }),
};

export const stepperTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('stepper', STEPPER_DESCRIPTION, inputSchema, async (input) => {
    try {
      const outcome = await ops.stepper(input);
      return toolText(outcome.text);
    } catch (error) {
      return failure('Stepper refused', error);
    }
  });
