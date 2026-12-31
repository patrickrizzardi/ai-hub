import { z } from 'zod';
import { DISCUSS_FIRST_MAX } from '../../../../shared/validation/SessionQuestion';
import { OWNER_READS } from '../../../../shared/ownerText';
import { DISCUSS_META } from '../toolEvents';
import { toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { DiscussTool } from './ownerQuestionOps';

const NO_WORDS = 'null';

export const discussFirstField = (stops: string): z.ZodOptional<z.ZodNullable<z.ZodString>> =>
  z
    .string()
    .max(DISCUSS_FIRST_MAX)
    .nullish()
    .describe(`Leave it out to ask normally. ${stops} ${OWNER_READS}`);

export const discussWordsOf = (discussFirst: string | null | undefined): string | null => {
  const trimmed = discussFirst?.trim() ?? '';
  return trimmed === '' || trimmed.toLowerCase() === NO_WORDS ? null : trimmed;
};

const NOT_ASKED =
  'Not asked: your words were posted in chat as your reply, and the question was not put to the owner. End your turn now and wait for the owner’s next message. Question calls are refused until it arrives.';

export const discussFirstResult = async (
  ops: HubOps,
  tool: DiscussTool,
  words: string,
): Promise<ToolText> => ({
  ...toolText(NOT_ASKED),
  _meta: { [DISCUSS_META]: await ops.discussFirst(tool, words) },
});
