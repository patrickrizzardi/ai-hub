import { z } from 'zod';
import { TEXT_EDIT_CALL_MAX } from '../../../../shared/validation/TextEdit';

/*
 * The `edits` argument of the tools that change part of a text (update_note, write_agent,
 * write_rule, write_runbook): one contract, applied by shared/utils/textEdits.ts and worded once, in
 * toolGroups/libraryBlock.ts. The caller words only what is edited and where the edits start from.
 */

const editInput = z.object({
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});

export const textEditsInput = ({
  ofText,
  startsFrom,
}: {
  ofText: string;
  startsFrom?: string;
}): z.ZodOptional<z.ZodArray<typeof editInput>> =>
  z
    .array(editInput)
    .min(1)
    .max(TEXT_EDIT_CALL_MAX)
    .optional()
    .describe(
      `Exact-text replacements of part of ${ofText}${startsFrom === undefined ? '' : `, starting from ${startsFrom}`}`,
    );
