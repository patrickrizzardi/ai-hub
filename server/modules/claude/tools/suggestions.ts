import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  HUB_SUGGESTION_OPEN_CAP,
  hubSuggestionKinds,
} from '../../../../shared/validation/HubSuggestion';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * suggest_hub_change: an agent tells the owner what the hub itself needs (board/hubSuggestions.ts).
 * It writes one suggestion as the caller's agent in the caller's session. Granted by attaching it to
 * the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const SUGGEST_HUB_CHANGE_DESCRIPTION = `Tell the owner what the hub itself needs: a tool it lacks, a hub tool whose description misled you, a feature, or a fix. It stores one suggestion as open and changes nothing else: it cannot file a card, edit a tool or delete anything, and you cannot read, edit or withdraw a suggestion afterwards. The owner reads suggestions on the Lessons page's Hub suggestions tab and may make a card from one, archive it with a reason, or leave it; you are not told what they decide, and nothing happens until they read it. It is for the hub, not for the project you work in, and not for a one-off slip of your own run: that belongs on a card (create_task) or in your report. You may hold at most ${HUB_SUGGESTION_OPEN_CAP} open suggestions at a time; the next is refused, with that said, until the owner has archived or filed some. Answers at once with the suggestion's id.`;

const suggestInput = {
  kind: z
    .enum(hubSuggestionKinds)
    .describe(
      'tool (a hub tool that does not exist and should), toolDescription (a hub tool whose description misled you or left out a limit), feature (something the hub does not do), fix (something the hub does wrongly), or other',
    ),
  title: z.string().describe('One line saying what the hub needs; 1 to 120 characters'),
  body: z
    .string()
    .describe(
      'What happened or what is missing, and what you would change; plain text, 1 to 4000 characters',
    ),
  targetTool: z
    .string()
    .nullish()
    .describe(
      'The hub tool this is about, by its name (record_lesson or mcp__hub__record_lesson); it must be a tool the hub has. Leave it out, or null, when it is about no particular tool, as for a tool that does not exist yet',
    ),
};

export const suggestHubChangeTool = (ops: HubOps): ReturnType<typeof tool<typeof suggestInput>> =>
  tool('suggest_hub_change', SUGGEST_HUB_CHANGE_DESCRIPTION, suggestInput, async (input) => {
    try {
      const suggestion = await ops.suggestionFile(input);
      return toolText(
        `Hub suggestion ${suggestion.id} recorded as open. The owner reads it on the Lessons page's Hub suggestions tab; you will not be told what they decide.`,
      );
    } catch (error) {
      return failure('Suggestion refused', error);
    }
  });
