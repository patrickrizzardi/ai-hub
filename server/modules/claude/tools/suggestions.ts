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

export const SUGGEST_HUB_CHANGE_DESCRIPTION = `Tell the owner about a change the hub's own code needs, on the server or in the UI: a missing tool or feature, a bug, or a wrong tool description. It stores one suggestion as open and changes nothing else; you cannot read, edit or withdraw it afterwards. The owner reads it on the Lessons page's Hub suggestions tab and may make a card from it, archive it or leave it; you are not told which. You may hold at most ${HUB_SUGGESTION_OPEN_CAP} open suggestions: the next is refused until the owner has archived or filed some. An agent-setup change with no plan to record a lesson against goes in your report to your dispatcher.`;

const suggestInput = {
  kind: z
    .enum(hubSuggestionKinds)
    .describe(
      "tool: a hub tool that does not exist. toolDescription: a tool's text misled you or left out a limit. feature: a feature the hub lacks. fix: a bug. other: any other change to the hub's code.",
    ),
  title: z.string().trim().min(1).max(120).describe('One line saying what change is needed'),
  body: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe('What happened or is missing, and what you would change; plain text'),
  targetTool: z
    .string()
    .nullish()
    .describe(
      'The hub tool it is about, by name (record_lesson or mcp__hub__record_lesson); anything that is not a hub tool is refused. Left out or null: about no particular tool',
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
