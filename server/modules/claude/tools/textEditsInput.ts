import { z } from 'zod';
import { TEXT_EDIT_CALL_MAX } from '../../../../shared/validation/TextEdit';

/*
 * The `edits` argument of the tools that change part of a text (update_note, write_agent,
 * write_rule, write_runbook): one contract, applied by shared/utils/textEdits.ts. The caller words
 * what is edited, where the edits start from, and what stays when the call is refused.
 */

const editInput = z.object({
  oldText: z.string().min(1).describe('Matched literally, character for character'),
  newText: z.string().describe('An empty string deletes the match'),
  replaceAll: z
    .boolean()
    .optional()
    .describe('true replaces every occurrence; left out, oldText must occur exactly once'),
});

export const textEditsInput = ({
  ofText,
  startsFrom,
  staysAs,
}: {
  ofText: string;
  startsFrom: string;
  staysAs: string;
}): z.ZodOptional<z.ZodArray<typeof editInput>> =>
  z
    .array(editInput)
    .min(1)
    .max(TEXT_EDIT_CALL_MAX)
    .optional()
    .describe(
      `Exact-text replacements of part of ${ofText}, applied in order, each to the result of the one before, starting from ${startsFrom}. An edit that matches nowhere, or more than once without replaceAll, refuses the whole call, naming its position (from 0) and the match count; ${staysAs}`,
    );
