import { z } from 'zod';
import { ATTACHMENTS_PER_MESSAGE } from '../../../../shared/validation/SessionFile';

/*
 * The attachmentIds input of the tools that send a message to another agent (dispatch_agent,
 * consult_agent, ask_agent, answer_agent): one schema field, so every route names the same sources.
 * What the hub does with the ids, and every refusal, is said once in the agents block
 * (toolGroups/agentsBlock.ts); what is checked is images/pass.ts's, the same for every route.
 */
export const attachmentIdsField = (): z.ZodOptional<z.ZodArray<z.ZodString>> =>
  z
    .array(z.string().min(1).max(100))
    .max(ATTACHMENTS_PER_MESSAGE)
    .optional()
    .describe(
      'Ids from the <attachments> block of the message that brought each to you, or from the answer of share_image or share_file. Left out or empty: nothing is passed',
    );
