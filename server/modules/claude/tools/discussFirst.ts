import { z } from 'zod';
import { DISCUSS_FIRST_MAX } from '../../../../shared/validation/SessionQuestion';
import { OWNER_READS } from '../../../../shared/ownerText';
import { DISCUSS_META } from '../toolEvents';
import { toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { DiscussTool } from './ownerQuestionOps';

export const discussFirstField = (whatWaits: string): z.ZodNullable<z.ZodString> =>
  z
    .string()
    .min(1)
    .max(DISCUSS_FIRST_MAX)
    .nullable()
    .describe(`Your words for the owner when ${whatWaits}. ${OWNER_READS}`);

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
